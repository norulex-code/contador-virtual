import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ambiente, CNPJ } from './apoio/ambiente.js';
import { criarApi } from '../src/api.js';
import { criarContas } from '../src/auth/contas.js';

function casa(o = {}) {
  const x = ambiente(o), contas = criarContas(x.db); let trabalho = Promise.resolve();
  const motor = o.real ? { ...x.motor, simulado: false } : x.motor, api = criarApi({ db: x.db, motor, contas, receita: x.rec, status: () => ({}), consultar: async () => ({}), raizes: o.raizes, emSegundoPlano: (p) => { trabalho = p; } });
  const pessoa = (email, papel = 'cliente') => ({ id: contas.criar({ email, papel }, 't'), email, papel });
  return { x, pessoa, ir: async (u, metodo, caminho, corpo) => { const r = await api.tratar({ metodo, caminho: '/api' + caminho, usuario: u, corpo }); await trabalho; return r; } };
}
test('modo autônomo: do cadastro à guia, só com o dono', async () => {
  const { x, pessoa, ir } = casa(), dona = pessoa('dona@x.com');
  await assert.rejects(ir(dona, 'POST', '/minha-empresa', { cnpj: CNPJ(1) }), /aceite/); const { id } = await ir(dona, 'POST', '/minha-empresa', { cnpj: CNPJ(1), aceito: true }), ver = () => ir(dona, 'GET', `/clientes/${id}`), faz = (m, c, b) => ir(dona, m, `/clientes/${id}${c}`, b);
  let c = await ver(); assert.equal(c.autonomo, true); assert.equal(c.email, 'dona@x.com'); assert.equal(c.modo, 'revisao'); assert.deepEqual(c.pendencias.map((p) => p.acao), ['enquadramento']);
  await faz('PATCH', '', { config: { anexo: 'I', tratamentos: [] }, classificacao_ok: true }); await faz('POST', '/receita', { comp: '2026-10', linhas: [{ valor: 40_000_00 }] }); c = await ver(); assert.deepEqual(c.pendencias.map((p) => p.acao), ['historico']); assert.ok(c.faltando.length);
  await faz('POST', '/historico', { meses: c.historico.map((m) => ({ comp: m.comp, interno: 40_000_00 })) }); c = await ver(); assert.deepEqual(c.pendencias.map((p) => p.acao), ['autorizar']); assert.match(c.pendencias[0].detalhe, /Você pediu para autorizar/); assert.equal(c.guias.length, 0); assert.ok(x.envios().some((e) => e.chave.startsWith('autorizar:')));
  const m = c.meses.find((y) => y.comp === '2026-10'); assert.ok(m.resultado); await assert.rejects(faz('POST', '/apuracoes/2026-10/aprovar', { total: m.oficial + 1 }), /mudou/); await faz('POST', '/apuracoes/2026-10/aprovar', { total: m.oficial }); c = await ver(); assert.equal(c.guias.length, 1); assert.deepEqual(c.pendencias, []);
  await ir(dona, 'POST', `/guias/${c.guias[0].id}/pagar`); assert.equal((await ver()).guias[0].estado, 'paga'); await faz('POST', '/apuracoes/2026-10/reabrir'); assert.equal(x.ap(id, '2026-10').estado, 'aberta');
  assert.ok(x.db.um("SELECT 1 FROM auditoria WHERE acao = 'aceitar_termo' AND quem = 'dona@x.com'"));
});
test('MEI autônomo: guia sem nenhuma pergunta', async () => { const { pessoa, ir } = casa({ cadastro: { mei: true } }), d = pessoa('m@x.com'), { id } = await ir(d, 'POST', '/minha-empresa', { cnpj: CNPJ(1), aceito: true }), c = await ir(d, 'GET', `/clientes/${id}`); assert.deepEqual(c.pendencias, []); assert.equal(c.guias.length, 1); });
test('cadastro pelo dono: regime, situação, repetição e prova de propriedade', async () => {
  let k = casa({ cadastro: { simples: false } }), d = k.pessoa('a@x.com'); await assert.rejects(k.ir(d, 'POST', '/minha-empresa', { cnpj: CNPJ(1), aceito: true }), /MEI nem no Simples/); k = casa({ cadastro: { situacao_cadastral: 'BAIXADA' } }); await assert.rejects(k.ir(k.pessoa('a@x.com'), 'POST', '/minha-empresa', { cnpj: CNPJ(1), aceito: true }), /não está ativa/);
  k = casa(); d = k.pessoa('a@x.com'); await k.ir(d, 'POST', '/minha-empresa', { cnpj: CNPJ(1), aceito: true }); await assert.rejects(k.ir(k.pessoa('b@x.com'), 'POST', '/minha-empresa', { cnpj: CNPJ(1), aceito: true }), /já está cadastrado/); await assert.rejects(k.ir(k.pessoa('c@x.com', 'contador'), 'POST', '/minha-empresa', { cnpj: CNPJ(2), aceito: true }), /não permite/);
  k = casa({ real: true }); await assert.rejects(k.ir(k.pessoa('a@x.com'), 'POST', '/minha-empresa', { cnpj: CNPJ(1), aceito: true }), /certificado/);
});
test('limites do dono: fora do modo autônomo, na empresa alheia e nos dados do escritório', async () => {
  const { x, pessoa, ir } = casa(), dona = pessoa('d@x.com'), outro = pessoa('o@x.com'), chefe = pessoa('chefe@x.com', 'contador'), id = await x.motor.cadastrar({ cnpj: CNPJ(1), email: 'd@x.com' }, 't'); x.db.rodar('INSERT INTO acessos_portal VALUES (?,?)', dona.id, id); const u = `/clientes/${id}`;
  const acoes = [['PATCH', u, { classificacao_ok: true }], ['POST', u + '/historico', { meses: [] }], ['POST', u + '/folha', { comp: '2026-10', valor: 1 }], ['POST', u + '/apuracoes/2026-10/aprovar', { total: 1 }], ['POST', u + '/apuracoes/2026-10/reabrir', {}], ['POST', u + '/processar', {}]];
  for (const [m, c, b] of acoes) await assert.rejects(ir(dona, m, c, b), /escritório/); assert.equal((await ir(dona, 'GET', u)).pendencias, undefined);
  await ir(chefe, 'PATCH', u, { config: { autonomo: true } }); for (const [m, c, b] of acoes) await assert.rejects(ir(outro, m, c, b), /não encontrado/);
  for (const b of [{ regime: 'MEI' }, { ativo: false }, { desde: '2026-01' }, { config: { autonomo: false } }, { config: { issAliquota: 2 } }]) await assert.rejects(ir(dona, 'PATCH', u, b), /escritório/); await ir(dona, 'PATCH', u, { config: { anexo: 'III' }, classificacao_ok: true });
  x.historico(id, '2026-10', 1_000_00); await ir(dona, 'POST', u + '/receita', { comp: '2026-10', linhas: [{ valor: 1_000_00 }] }); const t = x.ap(id, '2026-10').total_oficial; await assert.rejects(ir(dona, 'POST', u + '/apuracoes/2026-10/aprovar', { total: t }), /aceite/); await ir(dona, 'POST', u + '/apuracoes/2026-10/aprovar', { total: t, aceito: true }); assert.equal(x.guias(id).length, 1);
  x.motor.abrir({ id }, '', 'EXCLUIDA', 'x', 'y'); const e = x.db.um("SELECT id FROM excecoes WHERE codigo = 'EXCLUIDA'").id; await assert.rejects(ir(dona, 'POST', `/excecoes/${e}/resolver`), /dados pedidos/); await assert.rejects(ir(outro, 'POST', `/excecoes/${e}/resolver`), /não encontrado/);
  await ir(chefe, 'PATCH', u, { regime: 'PRESUMIDO' }); await assert.rejects(ir(dona, 'POST', u + '/processar'), /escritório/);
});
test('produção: só vale certificado que chega à raiz confiável', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'icp-')), f = (n) => join(dir, n), ssl = (...a) => execFileSync('openssl', a, { stdio: 'pipe' }), A = CNPJ(1), nome = `/O=ICP-Brasil/CN=EMPRESA:${A}`;
  try {
    writeFileSync(f('cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ca\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\n'); // o openssl do macOS não marca a raiz como AC por padrão
    const raiz = (n) => ssl('req', '-x509', '-config', f('cnf'), '-newkey', 'rsa:2048', '-nodes', '-keyout', f(n + '.k'), '-out', f(n + '.c'), '-days', '400', '-subj', '/CN=Raiz Teste');
    const emitir = (n, pai, sujeito, ca) => { writeFileSync(f('ext'), `basicConstraints=critical,CA:${ca ? 'TRUE' : 'FALSE'}`); ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', f(n + '.k'), '-out', f(n + '.r'), '-subj', sujeito); ssl('x509', '-req', '-in', f(n + '.r'), '-CA', f(pai + '.c'), '-CAkey', f(pai + '.k'), '-CAcreateserial', '-days', '300', '-extfile', f('ext'), '-out', f(n + '.c')); };
    const pfx = (n, ...cadeia) => { writeFileSync(f('cad'), cadeia.map((c) => readFileSync(f(c + '.c'))).join('')); ssl('pkcs12', '-export', '-inkey', f(n + '.k'), '-in', f(n + '.c'), ...(cadeia.length ? ['-certfile', f('cad')] : []), '-out', f(n + '.p'), '-passout', 'pass:s'); return readFileSync(f(n + '.p')).toString('base64'); };
    raiz('oficial'); raiz('falsa'); emitir('ac', 'oficial', '/CN=AC Teste', true); emitir('bom', 'ac', nome); emitir('forjado', 'falsa', nome); emitir('comum', 'ac', '/CN=PESSOA'); emitir('neto', 'comum', nome);
    ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('caseiro.k'), '-out', f('caseiro.c'), '-days', '300', '-subj', nome);
    const raizes = readFileSync(f('oficial.c'), 'utf8'), k = casa({ real: true, raizes }), d = k.pessoa('a@x.com'), tenta = (p, x = k, u = d) => x.ir(u, 'POST', '/minha-empresa', { pfx: p, senha: 's', aceito: true });
    for (const p of [pfx('caseiro'), pfx('forjado', 'falsa'), pfx('neto', 'comum', 'ac'), pfx('bom')]) await assert.rejects(tenta(p), /ICP-Brasil/);
    const s = casa({ real: true }); await assert.rejects(tenta(pfx('bom', 'ac'), s, s.pessoa('a@x.com')), /não foi liberado/); assert.ok((await tenta(pfx('bom', 'ac'))).id);
  } finally { rmSync(dir, { recursive: true }); }
});
