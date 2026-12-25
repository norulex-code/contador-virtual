import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ambiente, CNPJ } from './apoio/ambiente.js';
import { abrirBanco } from '../src/banco.js';
import { criarApi } from '../src/api.js';
import { criarContas } from '../src/auth/contas.js';

const nfse = (n, data, valor, doc, nome, emit = CNPJ(1)) => ({ nome: `${n}.xml`, xml: `<NFSe><infNFSe Id="NFS${String(n).padStart(50, '2')}"><nNFSe>${n}</nNFSe><emit><CNPJ>${emit}</CNPJ></emit><DPS><infDPS><dCompet>${data}</dCompet><prest><CNPJ>${emit}</CNPJ></prest><toma>${doc ? `<CNPJ>${doc}</CNPJ>` : ''}<xNome>${nome}</xNome></toma><serv><cServ><xDescServ>Honorários</xDescServ></cServ></serv><valores><vServPrest><vServ>${valor}</vServ></vServPrest></valores></infDPS></DPS></infNFSe></NFSe>` });
async function casa() {
  const x = ambiente({ cadastro: { cnae: '6911701' } }), contas = criarContas(x.db); let t = Promise.resolve(); const api = criarApi({ db: x.db, motor: x.motor, contas, receita: x.rec, status: () => ({}), consultar: async () => ({}), emSegundoPlano: (p) => { t = p; } });
  const pessoa = (email, papel) => ({ id: contas.criar({ email, papel }, 't'), email, papel }), chefe = pessoa('c@x.com', 'contador'), id = await x.motor.cadastrar({ cnpj: CNPJ(1) }, 't');
  return { x, id, chefe, pessoa, ir: async (m, c, b, u = chefe, q = {}) => { const r = await api.tratar({ metodo: m, caminho: `/api/clientes/${id}${c}`, usuario: u, corpo: b || {}, consulta: q }); await t; return r; } };
}
test('resumo por cliente: soma por CNPJ e mês, com as notas antigas fora do imposto', async () => {
  const { x, id, ir } = await casa(), A = CNPJ(5), B = CNPJ(6), xml = (...arquivos) => ir('POST', '/xml', { arquivos }), ver = (ano) => ir('GET', '/tomadores', null, undefined, { ano });
  const r = await xml(nfse(1, '2026-10-05', '100.00', A, 'Alfa Ltda'), nfse(2, '2026-10-06', '50.00', A, 'ALFA LTDA.'), nfse(3, '2026-09-05', '100.00', A, 'Alfa Ltda'), nfse(4, '2026-09-05', '900.00', B, 'Beta'), nfse(5, '2025-12-05', '70.00', B, 'Beta'), nfse(6, '2026-10-01', '1.00', A, 'Alfa', CNPJ(9)));
  assert.deepEqual([r.importadas, r.anteriores, r.recusadas.length], [3 - 1, 3, 1]);
  let s = await ver(); assert.equal(s.ano, '2026'); assert.deepEqual(s.anos, ['2026', '2025']); assert.equal(s.total, 1150_00); assert.equal(s.notas, 4); assert.deepEqual(s.meses, ['2026-09', '2026-10']); assert.deepEqual(s.tomadores.map((t) => [t.doc, t.total]), [[B, 900_00], [A, 250_00]]); assert.deepEqual(s.tomadores[1].meses, { '2026-09': 100_00, '2026-10': 150_00 }); assert.equal((await ver('2025')).total, 70_00);
  const c = x.motor.dados.cliente(id); assert.equal(x.motor.dados.documentos(c, '2026-10').reduce((t, d) => t + d.valor, 0), 150_00); assert.equal(x.motor.dados.documentos(c, '2026-09').length, 0); assert.equal(x.db.um("SELECT COUNT(*) n FROM documentos WHERE comp < '2026-10'").n, 0);
  assert.equal((await xml(nfse(3, '2026-09-05', '100.00', A, 'Alfa Ltda'))).repetidas, 1);
  const canc = { nome: 'c.xml', xml: `<evento><e101101><xDesc>c</xDesc></e101101><chNFSe>${String(4).padStart(50, '2')}</chNFSe></evento>` }; assert.equal((await xml(canc)).canceladas, 1); assert.equal((await ver()).total, 250_00);
  await xml(nfse(7, '2026-10-07', '5.00', '', 'alfa ltda')); assert.equal((await ver()).tomadores.length, 1);
});
test('nota antiga digitada: valida, não repete, sai da lista e cede lugar ao XML', async () => {
  const { ir, x } = await casa(), n = { numero: '40', data: '2026-08-03', valor: 300_00, doc: CNPJ(5), nome: 'Alfa' }, inc = (o) => ir('POST', '/anteriores', { ...n, ...o }), ver = () => ir('GET', '/tomadores');
  await assert.rejects(inc({ data: '2026-10-03' }), /entram pelo XML/); await assert.rejects(inc({ doc: '123' }), /inválido/); await assert.rejects(inc({ valor: 0 }), /valor/); await assert.rejects(inc({ data: '2026-02-31' }), /Data/); await inc({}); await assert.rejects(inc({}), /já está/);
  await inc({ numero: '41' }); let s = await ver(); assert.equal(s.total, 600_00); const m = s.tomadores[0].notas.find((y) => y.numero === '41').manual; await ir('DELETE', '/anteriores/' + m); assert.equal((await ver()).total, 300_00);
  await ir('POST', '/xml', { arquivos: [nfse(40, '2026-08-03', '300.00', CNPJ(5), 'Alfa')] }); s = await ver(); assert.equal(s.total, 300_00); assert.equal(s.tomadores[0].notas[0].manual, null); assert.equal(x.db.um('SELECT COUNT(*) n FROM documentos').n, 0);
});
test('acesso ao resumo: só a própria empresa, e o dono comum não digita notas', async () => {
  const { x, id, ir, pessoa } = await casa(), dono = pessoa('d@x.com', 'cliente'), outro = pessoa('o@x.com', 'cliente'), leitor = pessoa('l@x.com', 'leitor'), n = { numero: '1', data: '2026-08-03', valor: 1, nome: 'A' }; x.db.rodar('INSERT INTO acessos_portal VALUES (?,?)', dono.id, id);
  assert.equal((await ir('GET', '/tomadores', null, dono)).total, 0); await ir('GET', '/tomadores', null, leitor); await assert.rejects(ir('GET', '/tomadores', null, outro), /não encontrado/); await assert.rejects(ir('POST', '/anteriores', n, dono), /escritório/); await assert.rejects(ir('POST', '/anteriores', n, leitor), /não permite/); await assert.rejects(ir('POST', '/anteriores', n, outro), /não encontrado/);
});
test('banco antigo ganha a coluna nova sem perder dados', () => {
  const d = mkdtempSync(join(tmpdir(), 'mig-')), f = join(d, 'a.db');
  try { abrirBanco(f).fechar(); let s = new DatabaseSync(f); s.exec("ALTER TABLE documentos DROP COLUMN tomador_doc; DROP TABLE notas_anteriores; INSERT INTO clientes (cnpj, razao, regime, desde, criado_em) VALUES ('1','X','SIMPLES','2026-01','x'); INSERT INTO documentos (cliente_id, comp, tipo, chave, valor, origem, criado_em) VALUES (1,'2026-01','NFSE','k',5,'xml','x')"); s.close(); const b = abrirBanco(f); assert.equal(b.um('SELECT tomador_doc, valor FROM documentos').valor, 5); b.fechar(); abrirBanco(f).fechar(); } finally { rmSync(d, { recursive: true }); }
});
test('advocacia no Simples: Anexo IV automático; os demais casos ainda pedem confirmação', async () => {
  const x = ambiente({ cadastro: { cnae: '6911701' } }), id = await x.motor.cadastrar({ cnpj: CNPJ(1) }, 't'), c = () => x.motor.dados.cliente(id); await x.motor.cicloCliente(id); assert.equal(c().classificacao_ok, 1); assert.equal(c().config.anexo, 'IV'); assert.ok(!x.exc(id).includes('CLASSIFICACAO')); assert.equal(x.db.um("SELECT COUNT(*) n FROM auditoria WHERE acao = 'enquadrar_automatico'").n, 1);
  for (const [cad, muda] of [[{ cnae: '6911703' }], [{ cnae: '6920601' }], [{ cnae: '6911701' }, "UPDATE clientes SET config = json_set(config, '$.anexo', 'III')"], [{ cnae: '6911701' }, "UPDATE clientes SET regime = 'PRESUMIDO'"]]) { const y = ambiente({ cadastro: cad }), k = await y.motor.cadastrar({ cnpj: CNPJ(1) }, 't'); if (muda) y.db.rodar(muda); await y.motor.cicloCliente(k); assert.ok(y.exc(k).includes('CLASSIFICACAO'), JSON.stringify(cad)); }
  const z = ambiente({ cadastro: { cnae: '6911701' } }), k = await z.motor.cadastrar({ cnpj: CNPJ(1) }, 't'); z.motor.abrir({ id: k }, '2026-10', 'CLASSIFICACAO', 'x', 'y'); await z.motor.cicloCliente(k); assert.ok(!z.exc(k).includes('CLASSIFICACAO'));
  const pend = z.motor.dados.cliente(k); z.historico(k, '2026-10', 10_000_00); z.receita(k, '2026-10', 10_000_00); await z.motor.cicloCliente(k); assert.deepEqual(z.exc(k).filter((e) => e === 'APROVACAO'), ['APROVACAO']); assert.equal(z.guias(k).length, 0); assert.equal(pend.regime, 'SIMPLES');
});
