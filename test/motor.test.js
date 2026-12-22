import test from 'node:test';
import assert from 'node:assert/strict';
import { ambiente, CNPJ } from './apoio/ambiente.js';
import { fixarRelogio } from '../src/nucleo/datas.js';
import { ErroSerpro } from '../src/integracoes/serpro.js';

async function simples(o) { const x = ambiente(o), id = await x.motor.cadastrar({ cnpj: CNPJ(1), email: 'cliente@empresa.com' }, 'teste'); return { x, id }; }
async function pronto(o) { const { x, id } = await simples(o); x.ok(id); x.historico(id, '2026-10', 50_000_00); x.receita(id, '2026-10', 50_000_00); return { x, id }; }

test('Simples: do CNPJ à guia enviada, com uma única aprovação na primeira competência', async () => {
  const { x, id } = await simples();
  await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['CLASSIFICACAO']);
  x.ok(id); await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['FATURAMENTO']); assert.equal(x.envios().filter((e) => e.chave.startsWith('pedir:')).length, 1);
  x.receita(id, '2026-10', 50_000_00); await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['HISTORICO_INCOMPLETO']);
  x.historico(id, '2026-10', 50_000_00); await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['APROVACAO']);
  const a = x.ap(id, '2026-10'); assert.equal(a.total, a.total_oficial); assert.equal(x.guias(id).length, 0);
  assert.throws(() => x.motor.aprovar(id, '2026-10', a.total + 1, 'c'), /mudou/);
  x.motor.aprovar(id, '2026-10', a.total, 'contador'); await x.motor.ciclo();
  assert.equal(x.ap(id, '2026-10').estado, 'concluida'); assert.deepEqual(x.exc(id), []);
  const [g] = x.guias(id); assert.equal(g.valor, a.total); assert.equal(g.vencimento, '2026-11-23'); assert.equal(g.origem, 'simulada'); assert.equal(g.estado, 'enviada');
  assert.equal(x.envios().at(-1).estado, 'simulado');
  // mês seguinte: sem nenhuma aprovação
  x.api.marcarPaga(x.motor.dados.cliente(id).cnpj, '2026-10');
  fixarRelogio('2026-12-05'); x.receita(id, '2026-11', 52_000_00); await x.motor.ciclo();
  assert.equal(x.ap(id, '2026-11').estado, 'concluida'); assert.equal(x.guias(id).length, 2);
});
test('repetir o ciclo não declara, não emite e não envia em dobro', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c');
  for (let i = 0; i < 4; i++) await x.motor.ciclo();
  assert.equal(x.api.chamadas.filter((c) => c === 'TRANSDECLARACAO11').length, 2); // cálculo + transmissão
  assert.equal(x.guias(id).length, 1); assert.equal(x.envios().filter((e) => e.guia_id).length, 1);
});
test('transmissão sem resposta que chegou: confirma na Receita e não transmite de novo', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c');
  x.api.falhas.TRANSDECLARACAO11 = { erro: new ErroSerpro('tempo esgotado', { incerto: true }), uma: true, depois: true };
  await x.motor.ciclo(); assert.equal(x.ap(id, '2026-10').estado, 'incerta'); assert.ok(x.exc(id).includes('RECEITA'));
  await x.motor.ciclo(); assert.equal(x.ap(id, '2026-10').estado, 'concluida'); assert.deepEqual(x.exc(id), []);
  assert.equal(x.api.chamadas.filter((c) => c === 'TRANSDECLARACAO11').length, 2); assert.equal(x.guias(id).length, 1);
});
test('transmissão sem resposta que não chegou: consulta e refaz', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c');
  x.api.falhas.TRANSDECLARACAO11 = { erro: new ErroSerpro('queda', { incerto: true }), uma: true };
  await x.motor.ciclo(); assert.equal(x.ap(id, '2026-10').estado, 'incerta');
  await x.motor.ciclo(); assert.equal(x.ap(id, '2026-10').estado, 'concluida'); assert.equal(x.api.chamadas.filter((c) => c === 'TRANSDECLARACAO11').length, 3);
});
test('falha só na emissão do DAS: a declaração não é refeita', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c');
  x.api.falhas.GERARDAS12 = { erro: new ErroSerpro('fora do ar'), uma: true };
  await x.motor.ciclo(); assert.equal(x.ap(id, '2026-10').estado, 'transmitida'); await x.motor.ciclo();
  assert.equal(x.ap(id, '2026-10').estado, 'concluida'); assert.equal(x.api.chamadas.filter((c) => c === 'TRANSDECLARACAO11').length, 2);
});
test('divergência com a Receita e faturamento fora do padrão pedem conferência', async () => {
  const { x, id } = await pronto(); x.db.rodar('UPDATE clientes SET primeira_ok = 1 WHERE id = ?', id);
  const f = x.api.calcular; x.api.calcular = (...a) => ({ ...f(...a), CPP: 1 }); await x.motor.ciclo();
  assert.match(x.db.um("SELECT detalhe FROM excecoes WHERE codigo = 'APROVACAO'").detalhe, /difere/);
  const y = (await pronto()); y.x.db.rodar('UPDATE clientes SET primeira_ok = 1'); y.x.receita(y.id, '2026-10', 200_000_00); await y.x.motor.ciclo();
  assert.match(y.x.db.um("SELECT detalhe FROM excecoes WHERE codigo = 'APROVACAO'").detalhe, /foge do padrão/);
});
test('valor que muda depois da aprovação exige aprovar de novo', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c');
  x.receita(id, '2026-10', 1_000_00); await x.motor.ciclo(); assert.equal(x.ap(id, '2026-10').estado, 'revisao'); assert.equal(x.guias(id).length, 0);
});
test('sem procuração: abre exceção, tenta uma vez por dia e se recupera', async () => {
  const { x, id } = await pronto(); x.api.falhas.CONSDECLARACAO13 = { erro: new ErroSerpro('sem procuração', { semAcesso: true }) };
  await x.motor.ciclo(); await x.motor.ciclo(); assert.ok(x.exc(id).includes('ACESSO')); assert.equal(x.api.chamadas.length, 1);
  fixarRelogio('2026-11-11'); x.api.falhas = {}; await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['APROVACAO']);
});
test('retificação: nova declaração, nova guia e a antiga substituída', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c'); await x.motor.ciclo();
  const antes = x.guias(id)[0].valor; x.receita(id, '2026-10', 10_000_00); assert.ok(x.exc(id).includes('SITUACAO'));
  x.motor.reabrir(id, '2026-10', 'c'); await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['APROVACAO']);
  x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c'); await x.motor.ciclo();
  const g = x.guias(id); assert.deepEqual(g.map((y) => y.estado), ['substituida', 'enviada']); assert.ok(g[1].valor > antes);
});
test('retificação com queda: a declaração antiga não é confundida com a nova', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c'); await x.motor.ciclo();
  x.receita(id, '2026-10', 10_000_00); x.motor.reabrir(id, '2026-10', 'c'); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c');
  x.api.falhas.TRANSDECLARACAO11 = { erro: new ErroSerpro('queda', { incerto: true }), uma: true }; await x.motor.ciclo(); assert.equal(x.ap(id, '2026-10').estado, 'incerta');
  await x.motor.ciclo(); assert.equal(x.ap(id, '2026-10').estado, 'concluida'); assert.equal(x.guias(id).length, 2); assert.ok(x.guias(id)[1].valor > x.guias(id)[0].valor);
});
test('MEI: só com o CNPJ, a guia sai sem intervenção; lembrete e e-mail ausente', async () => {
  const x = ambiente({ cadastro: { mei: true } }), id = await x.motor.cadastrar({ cnpj: CNPJ(2) }, 't');
  await x.motor.ciclo(); assert.equal(x.guias(id).length, 1); assert.deepEqual(x.exc(id), ['EMAIL']);
  x.db.rodar("UPDATE clientes SET email = 'mei@x.com' WHERE id = ?", id); x.motor.enviarGuia(x.motor.dados.cliente(id), x.guias(id)[0].id); await x.motor.despachar(); assert.equal(x.guias(id)[0].estado, 'enviada');
  fixarRelogio('2026-11-20'); await x.motor.ciclo(); assert.equal(x.envios().filter((e) => e.chave.startsWith('lembrete')).length, 1);
});
test('guia do Simples vencida é reemitida; paga, encerra', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c'); await x.motor.ciclo();
  x.api.marcarPaga(x.motor.dados.cliente(id).cnpj, '2026-10'); fixarRelogio('2026-11-24'); await x.motor.ciclo(); assert.equal(x.guias(id)[0].estado, 'paga'); assert.equal(x.guias(id).length, 1);
});
test('Presumido: PIS e Cofins no mês, IRPJ e CSLL no fim do trimestre, ISS vira tarefa', async () => {
  const x = ambiente({ hoje: '2026-10-08', cadastro: { simples: false, cnae: '7112000' } }), id = await x.motor.cadastrar({ cnpj: CNPJ(3), email: 'a@b.com' }, 't');
  await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['REGIME']);
  x.db.rodar("UPDATE clientes SET regime = 'PRESUMIDO', classificacao_ok = 1, primeira_ok = 1, config = json_set(config, '$.issAliquota', 5) WHERE id = ?", id);
  x.historico(id, '2026-09', 100_000_00); x.receita(id, '2026-09', 100_000_00); await x.motor.ciclo();
  assert.deepEqual(x.guias(id).map((g) => [g.tipo, g.valor, g.codigo]), [['PIS', 650_00, '8109'], ['COFINS', 3_000_00, '2172'], ['IRPJ', 18_000_00, '2089'], ['CSLL', 8_640_00, '2372']]);
  assert.deepEqual(x.exc(id), ['ISS']);
});
test('Lucro Real sempre para na conferência', async () => {
  const x = ambiente({ cadastro: { simples: false } }), id = await x.motor.cadastrar({ cnpj: CNPJ(4), email: 'a@b.com', regime: 'REAL' }, 't'); x.ok(id); x.db.rodar('UPDATE clientes SET primeira_ok = 1');
  x.receita(id, '2026-10', 500_000_00); await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['APROVACAO']);
});
test('sem faturamento: declara zero e avisa que não há guia', async () => {
  const { x, id } = await simples(); x.ok(id); x.historico(id, '2026-10', 0); x.db.rodar('UPDATE clientes SET primeira_ok = 1'); x.motor.confirmar(x.motor.dados.cliente(id), '2026-10', 'cliente'); await x.motor.ciclo();
  assert.equal(x.ap(id, '2026-10').estado, 'concluida'); assert.equal(x.guias(id).length, 0); assert.ok(x.envios().some((e) => e.chave.startsWith('semguia')));
});
test('PGDAS-D de 2027 não é transmitido pela API antiga', async () => {
  const { x, id } = await simples({ hoje: '2027-02-05' }); x.ok(id); x.historico(id, '2027-01', 50_000_00); x.db.rodar("UPDATE clientes SET primeira_ok = 1"); x.receita(id, '2027-01', 50_000_00); await x.motor.ciclo();
  assert.deepEqual(x.exc(id), ['PGDASD_2027']); assert.ok(!x.api.chamadas.includes('TRANSDECLARACAO11'));
});
test('Simples vencido e não pago: reemite com multa e juros, no máximo uma vez por validade', async () => {
  const { x, id } = await pronto(); await x.motor.ciclo(); x.motor.aprovar(id, '2026-10', x.ap(id, '2026-10').total_oficial, 'c'); await x.motor.ciclo();
  fixarRelogio('2026-11-24'); await x.motor.ciclo(); await x.motor.ciclo(); const g = x.guias(id); assert.equal(g.length, 2); assert.ok(g[1].multa > 0 && g[1].valor > g[0].valor); assert.equal(g[1].pagar_ate, '2026-11-30');
  fixarRelogio('2026-12-01'); await x.motor.ciclo(); assert.ok(x.exc(id).includes('FATURAMENTO')); fixarRelogio('2027-01-04'); await x.motor.ciclo(); assert.ok(x.exc(id).includes('INADIMPLENTE'));
});
test('e-mail real: falha, espera e tenta de novo, com guia e memória em anexo', async () => {
  let n = 0; const enviados = [], base = ambiente(), oficial = Object.assign(Object.create(base.rec), { simulado: false });
  const { criarMotor } = await import('../src/automacao/motor.js');
  const m = criarMotor({ db: base.db, receita: oficial, cofre: base.cofre, consultarCnpj: async () => ({ razao: 'X', simples: true, cnae: '4781400', inicio_atividade: '2020-01-01' }), enviarEmail: async (e) => { if (!n++) throw new Error('caixa cheia'); enviados.push(e); } });
  const id = await m.cadastrar({ cnpj: CNPJ(8), email: 'c@x.com' }, 't'); base.ok(id); base.historico(id, '2026-10', 10_000_00); base.db.rodar('UPDATE clientes SET primeira_ok = 1'); m.gravarDocumento(m.dados.cliente(id), { tipo: 'INFORMADA', chave: 'a', comp: '2026-10', valor: 10_000_00 }, 't'); m.confirmar(m.dados.cliente(id), '2026-10', 'c');
  await m.ciclo(); assert.equal(base.guias(id)[0].estado, 'emitida'); await m.ciclo(); assert.equal(n, 1); fixarRelogio('2026-11-11'); await m.ciclo();
  assert.equal(enviados.length, 1); assert.deepEqual(enviados[0].anexos.map((a) => a.nome.split('_')[0]), ['DAS', 'Memoria']); assert.equal(base.guias(id)[0].estado, 'enviada');
});
test('guia simulada nunca sai por e-mail, mesmo com SMTP configurado', async () => {
  let n = 0; const { x, id } = await pronto({ enviarEmail: async () => { n++; } }); x.db.rodar('UPDATE clientes SET primeira_ok = 1'); await x.motor.ciclo(); assert.equal(x.guias(id).length, 1); assert.equal(n, 0);
});
test('cadastro recusa CNPJ inválido, repetido e certificado de outra empresa', async () => {
  const { x } = await simples(); await assert.rejects(x.motor.cadastrar({ cnpj: '11111111000100' }, 't'), /inválido/); await assert.rejects(x.motor.cadastrar({ cnpj: CNPJ(1) }, 't'), /já está/);
  await assert.rejects(x.motor.cadastrar({ cnpj: CNPJ(5), certificado: { cnpj: CNPJ(6), validoAte: '2027-01-01' } }, 't'), /outro CNPJ/);
});
test('Fator R: sem a folha do mês anterior para e avisa; informada, segue', async () => {
  const x = ambiente({ hoje: '2026-12-08', cadastro: { cnae: '6201501' } }), id = await x.motor.cadastrar({ cnpj: CNPJ(1), email: 'a@b.com', desde: '2026-10' }, 't'); x.ok(id); x.db.rodar('UPDATE clientes SET primeira_ok = 1'); x.historico(id, '2026-10', 50_000_00, 15_000_00);
  x.receita(id, '2026-10', 50_000_00); x.receita(id, '2026-11', 50_000_00); await x.motor.ciclo(); assert.deepEqual(x.exc(id), ['FOLHA_INCOMPLETA']); assert.match(x.db.um('SELECT detalhe FROM excecoes WHERE resolvida_em IS NULL').detalhe, /10\/2026/); assert.equal(x.ap(id, '2026-10').estado, 'concluida');
  x.db.rodar("UPDATE competencias SET folha = 1500000 WHERE comp = '2026-10'"); await x.motor.ciclo(); assert.deepEqual(x.exc(id), []); assert.equal(JSON.parse(x.ap(id, '2026-11').resultado).fatorR.anexo, 'III');
});
