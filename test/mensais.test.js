// Notas mensais: descrição com o mês certo, lote sem duplicidade e nada emitido sem autorização.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ambiente, CNPJ } from './apoio/ambiente.js';
import { fixarRelogio } from '../src/nucleo/datas.js';
import { preencher } from '../src/automacao/mensais.js';
import { criarApi } from '../src/api.js';

const END = { municipio: '3550308', cep: '01001000', logradouro: 'Praça da Sé', numero: '1', bairro: 'Sé' };
async function casa(o = {}) {
  const x = ambiente({ hoje: '2026-12-08', cadastro: { cnae: '6911701' }, ...o }), id = await x.motor.cadastrar({ cnpj: CNPJ(1), email: 'a@x.com' }, 't'); x.db.rodar("UPDATE clientes SET desde = '2026-11' WHERE id = ?", id);
  const M = x.motor.mensais, c = () => x.motor.dados.cliente(id), add = (n, valor, k = {}) => M.salvar(c(), { valor, servico: '171401', descricao: 'Honorários {mes}/{ano}', tomador: { doc: CNPJ(n), nome: 'CLIENTE ' + n, endereco: END }, ...k }, 't').id;
  const lista = (comp = '2026-12') => M.listar(c(), comp), emitir = (comp = '2026-12', extra = {}) => { const l = lista(comp); return M.emitir(c(), { comp, itens: l.itens.map(({ id: i, valor, descricao }) => ({ id: i, valor, descricao, ...extra })) }, 't'); };
  return { x, id, M, c, add, lista, emitir };
}
test('a descrição sempre leva o mês e o ano da nota', () => {
  assert.equal(preencher('Honorários {mes}/{ano}', '2026-11'), 'Honorários Novembro/2026'); assert.equal(preencher('{mes}/{ano}', '2027-01'), 'Janeiro/2027');
  assert.equal(preencher('Vence {vencimento}', '2026-11', 10), 'Vence 10/11/2026'); assert.equal(preencher('{vencimento}', '2027-02', 31), '28/02/2027');
});
test('lote: pendência, e-mail, emissão, faturamento e repetição', async () => {
  const { x, id, M, c, add, lista, emitir } = await casa(); add(71, 4000_00); add(72, 2000_00, { dia: 10, descricao: 'Vence {vencimento}' }); add(73, 1000_00, { issRetido: true, aliquota: 5 });
  await x.motor.cicloCliente(id); await x.motor.cicloCliente(id); assert.ok(x.exc(id).includes('NOTAS_MES')); assert.equal(x.envios().filter((e) => /Notas de 12\/2026/.test(e.assunto)).length, 1); assert.equal(M.listar(c(), '2026-12').itens.length, 3); assert.equal(x.db.um('SELECT COUNT(*) n FROM notas').n, 0, 'nada sai sem autorização');
  assert.deepEqual(lista().itens.map((i) => i.descricao), ['Honorários Dezembro/2026', 'Vence 10/12/2026', 'Honorários Dezembro/2026']);
  const [a, b] = await Promise.all([emitir(), emitir()]); assert.ok(a.notas.every((n) => n.estado === 'emitida')); assert.ok(b.notas.every((n) => ['emitida', 'confirmando'].includes(n.estado))); assert.equal(x.db.um('SELECT COUNT(*) n FROM notas').n, 3);
  await emitir(); assert.equal(x.db.um('SELECT COUNT(*) n FROM notas').n, 3); assert.equal(x.db.um("SELECT SUM(valor) v FROM documentos WHERE comp = '2026-12'").v, 7000_00); assert.match(x.db.um('SELECT tratamentos t FROM documentos WHERE valor = 100000').t, /ISS_RETIDO/);
  assert.ok(!x.exc(id).includes('NOTAS_MES')); assert.ok(lista().itens.every((i) => i.estado === 'emitida' && i.numero));
  const n = x.motor.notas.nota(1); await x.motor.notas.cancelar(c(), n, { motivo: 1, texto: 'Valor digitado errado' }, 't'); assert.equal(lista().itens[0].estado, 'cancelada'); await x.motor.cicloCliente(id); assert.ok(!x.exc(id).includes('NOTAS_MES'));
  const r = await M.emitir(c(), { comp: '2026-12', itens: [{ id: 1, valor: 3000_00, descricao: 'Refeita' }] }, 't'); assert.equal(r.notas[0].estado, 'emitida'); assert.equal(lista().itens[0].estado, 'emitida');
  fixarRelogio('2027-01-04'); assert.ok(lista('2027-01').itens.every((i) => i.estado === 'pendente' && !/2026/.test(i.descricao)));
});
test('nota que já existe no mês não é repetida por engano', async () => {
  const { x, id, M, c, add, lista } = await casa(); const m = add(71, 4000_00);
  x.motor.gravarDocumento(c(), { tipo: 'NFSE', chave: 'k1', comp: '2026-12', numero: '80', tomador: 'CLIENTE 71', tomador_doc: CNPJ(71), valor: 4000_00 }, 'xml'); assert.equal(lista().itens[0].estado, 'existe'); assert.equal(lista().itens[0].numero, '80'); assert.ok(!x.exc(id).includes('NOTAS_MES') || (M.avisar(c()), !x.exc(id).includes('NOTAS_MES')));
  const i = { id: m, valor: 4000_00, descricao: 'x y z' }; assert.equal((await M.emitir(c(), { comp: '2026-12', itens: [i] }, 't')).notas[0].estado, 'existe'); assert.equal((await M.emitir(c(), { comp: '2026-12', itens: [{ ...i, mesmoAssim: true }] }, 't')).notas[0].estado, 'emitida');
});
test('falha de uma nota não impede as outras; sem resposta não repete', async () => {
  const { x, c, M, add, lista, emitir } = await casa(); add(71, 100_00); add(72, 200_00);
  const ruim = await M.emitir(c(), { comp: '2026-12', itens: [{ id: 1, valor: 100_00, descricao: 'ab' }, { id: 2, valor: 200_00, descricao: 'correta' }] }, 't'); assert.deepEqual(ruim.notas.map((n) => n.estado), ['recusada', 'emitida']); assert.match(ruim.notas[0].erro, /Descreva/);
  x.db.rodar("INSERT INTO notas (cliente_id, pedido, serie, numero, id_dps, estado, comp, data, valor, dados, dps, quem, criada_em, tentada_em) SELECT cliente_id, 'mensal-000001-2026-12-1', serie, 99, id_dps, 'incerta', comp, data, valor, dados, dps, quem, criada_em, tentada_em FROM notas LIMIT 1"); assert.equal(lista().itens[0].estado, 'confirmando'); const antes = x.db.um('SELECT COUNT(*) n FROM notas').n; await emitir(); assert.equal(x.db.um('SELECT COUNT(*) n FROM notas').n, antes);
});
test('cadastro: validação, reajuste, encerramento, mês fechado e acesso', async () => {
  const { x, id, M, c, add, lista } = await casa(); const m = add(71, 100_00);
  assert.throws(() => add(71, 100_00), /já está na lista/); assert.throws(() => add(72, 1_00, { descricao: 'De {mês}' }), /Não reconheço/); assert.throws(() => add(72, 1_00, { descricao: 'Até {vencimento}' }), /dia do vencimento/); assert.throws(() => add(72, 1_00, { issRetido: true, aliquota: 9 }), /2% a 5%/); assert.throws(() => add(72, 0), /valor/);
  M.salvar(c(), { valor: 150_00, email: 'z@z.com' }, 't', m); assert.equal(lista().itens[0].valor, 150_00); assert.equal(lista().cadastro[0].email, 'z@z.com'); assert.equal(lista().cadastro[0].modelo, 'Honorários {mes}/{ano}');
  assert.throws(() => lista('2027-01'), /já começou/); x.db.rodar("UPDATE notas_mensais SET desde = '2026-11'"); assert.equal(lista('2026-11').bloqueio, null); assert.equal(lista('2026-11').data, '2026-11-30'); x.motor.confirmar(c(), '2026-11', 't'); assert.match(lista('2026-11').bloqueio, /já foi fechado/); await assert.rejects(M.emitir(c(), { comp: '2026-11', itens: [{ id: m, valor: 1_00, descricao: 'abc' }] }, 't'), /fechado/);
  M.encerrar(c(), m, 't'); assert.equal(lista().itens.length, 0); assert.equal(lista().cadastro.length, 0); assert.ok(!x.exc(id).includes('NOTAS_MES'));
  const api = criarApi({ db: x.db, motor: x.motor, contas: {}, receita: x.rec, status: () => ({}), consultar: async () => ({}), emSegundoPlano: () => {} }), ir = (papel, metodo, caminho, corpo) => api.tratar({ metodo, caminho: '/api' + caminho, usuario: { id: 9, email: 'q@x.com', papel }, corpo });
  await assert.rejects(ir('leitor', 'POST', `/clientes/${id}/mensais/emitir`, { comp: '2026-12', itens: [] }), /perfil/); await assert.rejects(ir('cliente', 'GET', `/clientes/${id}/mensais`), /não encontrado/); await assert.rejects(ir('admin', 'PATCH', `/clientes/${id}/mensais/${m}`, { desde: '2020-01' }), /não pode/); assert.equal((await ir('leitor', 'GET', `/clientes/${id}/mensais`)).comp, '2026-12');
});
