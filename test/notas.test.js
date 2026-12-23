import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, createVerify, X509Certificate } from 'node:crypto';
import { ambiente, CNPJ } from './apoio/ambiente.js';
import { fixarRelogio } from '../src/nucleo/datas.js';
import { cpfValido } from '../src/nucleo/documento.js';
import { limiteMei } from '../src/fiscal/mei.js';
import { servicosEmitiveis } from '../src/fiscal/servicos.js';
import { abrirPfx } from '../src/integracoes/certificado.js';
import { montarDps, montarCancelamento, assinar, idDps, limpo, Sefin, ErroNfse } from '../src/integracoes/nfse.js';
import { lerNfse } from '../src/integracoes/xml.js';
import { criarApi } from '../src/api.js';

const dir = mkdtempSync(join(tmpdir(), 'nf-')); after(() => rmSync(dir, { recursive: true }));
const A = CNPJ(1), T = CNPJ(77), f = (x) => join(dir, x);
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('k'), '-out', f('c'), '-days', '300', '-subj', `/C=BR/O=ICP-Brasil/CN=EMPRESA TESTE LTDA:${A}`], { stdio: 'pipe' });
execFileSync('openssl', ['pkcs12', '-export', '-inkey', f('k'), '-in', f('c'), '-out', f('p'), '-passout', 'pass:s'], { stdio: 'pipe' });
const cert = abrirPfx(readFileSync(f('p')), 's'), END = { municipio: '3550308', cep: '01001-000', logradouro: 'Praça da Sé', numero: '1', bairro: 'Sé' };
const base = { teste: true, cnpj: A, municipio: '3550308', serie: 500, numero: 7, emissao: '2026-11-10T08:59:00-03:00', data: '2026-11-10', servico: '010101', descricao: 'Site & loja <nova>\n"2ª fase"', valor: 1234_56, tomador: { doc: T, nome: 'João & Cia', email: 'a@b.com', endereco: END } };
let seq = 0; const pedido = (o = {}) => ({ pedido: `pedido-de-teste-${++seq}`, data: '2026-11-10', servico: '010101', descricao: 'Desenvolvimento de site', valor: 1_500_00, tomador: { doc: T, nome: 'Cliente Um Ltda' }, ...o });
async function empresa(o = {}, mei = true) { const x = ambiente({ cadastro: { mei, cnae: '6201501' }, ...o }), id = await x.motor.cadastrar({ cnpj: A, email: 'dona@empresa.com' }, 't'); x.notas = x.motor.notas; x.c = () => x.motor.dados.cliente(id); x.doc = () => x.db.todos('SELECT * FROM documentos WHERE cliente_id = ?', id); return { x, id }; }

function conferirAssinatura(xml, tag) {
  const NS = 'http://www.sped.fazenda.gov.br/nfse', DS = 'http://www.w3.org/2000/09/xmldsig#';
  const alvo = new RegExp(`<${tag} [\\s\\S]*</${tag}>`).exec(xml)[0].replace(`<${tag} `, `<${tag} xmlns="${NS}" `), info = /<SignedInfo>[\s\S]*<\/SignedInfo>/.exec(xml)[0].replace('<SignedInfo>', `<SignedInfo xmlns="${DS}">`);
  assert.equal(/<DigestValue>(.*?)</.exec(xml)[1], createHash('sha256').update(alvo).digest('base64'));
  const x509 = new X509Certificate(Buffer.from(/<X509Certificate>(.*?)</.exec(xml)[1], 'base64')); assert.ok(createVerify('RSA-SHA256').update(info).verify(x509.publicKey, /<SignatureValue>(.*?)</.exec(xml)[1], 'base64'));
  assert.equal(/URI="#(.*?)"/.exec(xml)[1], new RegExp(`<${tag} Id="(.*?)"`).exec(xml)[1]);
}
test('DPS: identificador, campos do MEI e do Simples e assinatura', () => {
  assert.equal(idDps(base), `DPS35503082${A}00500000000000000007`); assert.equal(idDps(base).length, 45);
  const mei = assinar(montarDps({ ...base, mei: true }, '1.01'), cert); conferirAssinatura(mei, 'infDPS');
  assert.match(mei, /<opSimpNac>2<\/opSimpNac><regEspTrib>/); assert.match(mei, /<indTotTrib>0</); assert.doesNotMatch(mei, /regApTribSN|pAliq|pTotTribSN|finNFSe|indDest/); assert.match(mei, /<xDescServ>Site &amp; loja &lt;nova&gt; "2ª fase"</); assert.match(mei, /<vServ>1234.56</);
  const me = assinar(montarDps({ ...base, mei: false, issRetido: true, aliquota: 5, cargaSimples: 6 }, '1.02'), cert); conferirAssinatura(me, 'infDPS');
  assert.match(me, /<opSimpNac>3<\/opSimpNac><regApTribSN>1</); assert.match(me, /<tpRetISSQN>2<\/tpRetISSQN><pAliq>5.00</); assert.match(me, /<pTotTribSN>6.00</); assert.match(me, /<tpEmit>1<\/tpEmit><finNFSe>0</); assert.match(me, /<\/toma><indDest>0</);
  conferirAssinatura(assinar(montarCancelamento({ teste: true, cnpj: A, chave: '1'.repeat(50), quando: base.emissao, motivo: 1, texto: 'Valor digitado errado' }, '1.01'), cert), 'infPedReg'); assert.equal(limpo('a\u0000\n b\u2028'), 'a b');
});
test('lista nacional completa, sem obra nem evento', () => { assert.equal(servicosEmitiveis.length, 304); for (const k of ['010101', '130301', '160201', '171401']) assert.ok(servicosEmitiveis.some((s) => s.codigo === k), k); assert.ok(!servicosEmitiveis.some((s) => ['070201', '120101', '990101'].includes(s.codigo))); });
test('CPF e limite do MEI proporcional', () => { assert.ok(cpfValido('52998224725')); assert.ok(!cpfValido('52998224724')); assert.ok(!cpfValido('11111111111')); assert.equal(limiteMei({ inicio: '2020-01-01', ano: '2026' }), 81_000_00); assert.equal(limiteMei({ inicio: '2026-07-10', ano: '2026' }), 40_500_00); });
test('emite, vira faturamento, gera PDF e cancela', async () => {
  const { x, id } = await empresa(), n = await x.notas.emitir(x.c(), pedido(), 'dona@empresa.com'); assert.equal(n.estado, 'emitida'); assert.match(n.chave, /^\d{50}$/); assert.equal(n.numero, '1');
  assert.deepEqual(x.doc().map((d) => [d.chave, d.valor, d.comp, d.tomador]), [[n.chave, 150000, '2026-11', 'Cliente Um Ltda']]); const lida = lerNfse(x.notas.nota(n.id).xml); assert.equal(lida.chave, n.chave); assert.equal(lida.emitente, A); assert.equal(lida.valor, 150000);
  assert.match(x.notas.pdf(x.c(), x.notas.nota(n.id)).toString('latin1'), /SIMULA/); assert.equal(x.notas.listar(x.c()).mei.emitido, 150000); assert.equal(x.notas.listar(x.c()).clientes[0].doc, T);
  await assert.rejects(x.notas.cancelar(x.c(), x.notas.nota(n.id), { motivo: 1, texto: 'curto' }, 'q'), /15 a 255/);
  const k = await x.notas.cancelar(x.c(), x.notas.nota(n.id), { motivo: 1, texto: 'Valor digitado errado' }, 'q'); assert.equal(k.estado, 'cancelada'); assert.equal(x.doc()[0].cancelado, 1); assert.equal(x.notas.listar(x.c()).mei.emitido, 0);
  await assert.rejects(x.notas.cancelar(x.c(), x.notas.nota(n.id), { motivo: 1, texto: 'Valor digitado errado' }, 'q'), /emitida/); assert.equal(x.motor.gravarDocumento(x.c(), { tipo: 'NFSE', chave: n.chave, comp: '2026-11', valor: 150000 }, 'NFS-e nacional'), false);
});
test('duplo clique devolve a mesma nota, também em paralelo', async () => {
  const { x } = await empresa(), p = pedido(), [a, b] = await Promise.all([x.notas.emitir(x.c(), p, 'q'), x.notas.emitir(x.c(), p, 'q')]); const c = await x.notas.emitir(x.c(), p, 'q'); assert.equal(a.id, b.id); assert.equal(a.id, c.id); assert.equal(x.motor.notas.listar(x.c()).notas.length, 1); assert.equal(x.doc().length, 1);
});
async function comSefin(o) { const { SefinSimulada } = await import('../src/integracoes/nfse.js'); const { abrirBanco } = await import('../src/banco.js'); const s = new SefinSimulada(abrirBanco()); const r = await empresa({ sefin: s, ...o }); return { ...r, s }; }
test('sem resposta, mas a nota saiu: consulta e não emite outra', async () => {
  const { x, s } = await comSefin(); s.falhas.emitir = { erro: new ErroNfse('tempo esgotado', { incerto: true }), depois: true };
  const n = await x.notas.emitir(x.c(), pedido(), 'q'); assert.equal(n.estado, 'emitida'); assert.deepEqual(s.chamadas, ['emitir', 'consultarDps', 'baixar']); assert.equal(x.doc().length, 1);
});
test('sem resposta e a nota não chegou: espera, consulta e libera nova emissão', async () => {
  const { x, id, s } = await comSefin(); s.falhas.emitir = { erro: new ErroNfse('tempo esgotado', { incerto: true }) };
  const n = await x.notas.emitir(x.c(), pedido(), 'q'); assert.equal(n.estado, 'incerta'); assert.ok(x.exc(id).includes('NOTA')); assert.equal(x.doc().length, 0);
  await x.notas.resolver(id); assert.equal(x.notas.nota(n.id).estado, 'incerta'); fixarRelogio('2026-11-11'); await x.notas.resolver(id); assert.equal(x.notas.nota(n.id).estado, 'recusada'); assert.ok(!x.exc(id).includes('NOTA')); assert.equal(s.chamadas.filter((c) => c === 'emitir').length, 1);
});
test('servidor caiu no meio do envio: o ciclo confere sozinho', async () => {
  const { x, id, s } = await comSefin(), n = await x.notas.emitir(x.c(), pedido(), 'q'); x.db.rodar("UPDATE notas SET estado = 'enviando', chave = NULL, xml = NULL WHERE id = ?", n.id); x.db.rodar('DELETE FROM documentos');
  await x.motor.cicloCliente(id); assert.equal(x.notas.nota(n.id).estado, 'emitida'); assert.equal(x.doc().length, 1); assert.equal(s.chamadas.filter((c) => c === 'emitir').length, 1);
});
test('recusa explica o motivo e não vira faturamento', async () => {
  const { x, s } = await comSefin(); s.falhas.emitir = { erro: new ErroNfse('E0041: município diferente', { codigos: ['E0041'] }) }; const n = await x.notas.emitir(x.c(), pedido(), 'q'); assert.equal(n.estado, 'recusada'); assert.match(n.erro, /E0041/); assert.equal(x.doc().length, 0);
  const m = await x.notas.emitir(x.c(), pedido(), 'q'); assert.equal(m.estado, 'emitida'); assert.equal(x.notas.nota(m.id).numero, 2);
});
test('número já usado por outro sistema: não toma a nota alheia e troca a série', async () => {
  const { x, s } = await comSefin(), outra = assinar(montarDps({ ...base, mei: true, numero: 1, emissao: '2026-10-01T10:00:00-03:00', valor: 99_00 }, '1.02')); await s.emitir(outra);
  const n = await x.notas.emitir(x.c(), pedido(), 'q'); assert.equal(n.estado, 'recusada'); assert.match(n.erro, /série/); assert.equal(x.doc().length, 0); const m = await x.notas.emitir(x.c(), pedido(), 'q'); assert.equal(m.estado, 'emitida'); assert.equal(x.notas.nota(m.id).serie, 501);
});
test('cancelamento sem resposta e cancelamento recusado', async () => {
  const { x, id, s } = await comSefin(), n = await x.notas.emitir(x.c(), pedido(), 'q'), c = (t = 'Serviço não foi prestado') => x.notas.cancelar(x.c(), x.notas.nota(n.id), { motivo: 2, texto: t }, 'q');
  s.falhas.cancelar = { erro: new ErroNfse('E9: prazo encerrado', { codigos: ['E9'] }) }; let r = await c(); assert.equal(r.estado, 'emitida'); assert.match(r.erro, /prazo/); assert.equal(x.doc()[0].cancelado, 0);
  s.falhas.cancelar = { erro: new ErroNfse('caiu', { incerto: true }) }; r = await c(); assert.equal(r.estado, 'cancelando'); fixarRelogio('2026-11-11'); await x.notas.resolver(id); assert.equal(x.notas.nota(n.id).estado, 'emitida');
  s.falhas.cancelar = { erro: new ErroNfse('caiu', { incerto: true }), depois: true }; r = await c(); assert.equal(r.estado, 'cancelada'); assert.equal(x.doc()[0].cancelado, 1);
});
test('conferências antes de emitir', async () => {
  const { x } = await empresa(), nao = (o, re) => assert.rejects(x.notas.emitir(x.c(), pedido(o), 'q'), re);
  await nao({ data: '2026-11-11' }, /futura/); await nao({ data: '2026-02-30' }, /inválida/); await nao({ data: '2026-01-05' }, /a partir de/); await nao({ servico: '070201' }, /obra/); await nao({ servico: '000000' }, /lista/); await nao({ valor: 0 }, /valor/); await nao({ valor: 10.5 }, /valor/); await nao({ descricao: ' ' }, /Descreva/); await nao({ tomador: { doc: '123', nome: 'X' } }, /inválido/); await nao({ tomador: { doc: A, nome: 'Eu mesma' } }, /própria/); await nao({ issRetido: true, aliquota: 5 }, /MEI/); await nao({ pedido: 'x' }, /Pedido/); assert.equal(x.notas.listar(x.c()).notas.length, 0);
  assert.equal((await x.notas.emitir(x.c(), pedido({ tomador: null }), 'q')).estado, 'emitida'); x.db.rodar("UPDATE clientes SET regime = 'PRESUMIDO'"); await nao({}, /MEI e Simples/);
});
test('Simples: retenção exige endereço; mês já fechado não aceita nota nova', async () => {
  const { x, id } = await empresa({}, false); await assert.rejects(x.notas.emitir(x.c(), pedido({ issRetido: true, aliquota: 3 }), 'q'), /endereço/);
  const n = await x.notas.emitir(x.c(), pedido({ issRetido: true, aliquota: 3, tomador: { doc: T, nome: 'Cliente', endereco: END } }), 'q'); assert.equal(n.estado, 'emitida'); assert.equal(x.doc()[0].tratamentos, '["ISS_RETIDO"]');
  x.receita(id, '2026-10', 10_000_00); await assert.rejects(x.notas.emitir(x.c(), pedido({ data: '2026-10-20' }), 'q'), /já foi fechado/);
});
test('SEFIN: envio, erros, respostas incertas e certificado obrigatório', async () => {
  const pedidos = []; let resp; const s = new Sefin({ teste: false, versao: '1.01', pedir: async (url, o) => { pedidos.push([o.metodo || 'GET', url, o]); if (resp instanceof Error) throw resp; return { status: resp[0], corpo: Buffer.from(resp[1] ? JSON.stringify(resp[1]) : '') }; } }), gz = (t) => zlib.gzipSync(t).toString('base64');
  resp = [201, { chaveAcesso: '5'.repeat(50), nfseXmlGZipB64: gz('<NFSe/>') }]; assert.equal((await s.emitir('<DPS/>', cert)).xml, '<NFSe/>'); assert.equal(pedidos[0][1], 'https://sefin.nfse.gov.br/SefinNacional/nfse'); assert.equal(zlib.gunzipSync(Buffer.from(JSON.parse(pedidos[0][2].corpo).dpsXmlGZipB64, 'base64')).toString(), '<DPS/>'); assert.equal(pedidos[0][2].key, cert.key);
  resp = [400, { erros: [{ Codigo: 'E0712', Descricao: 'Tributos' }] }]; await assert.rejects(s.emitir('x', cert), (e) => !e.incerto && e.codigos[0] === 'E0712' && /E0712: Tributos/.test(e.message)); resp = [403, null]; await assert.rejects(s.emitir('x', cert), (e) => !e.incerto && /certificado/.test(e.message));
  for (resp of [[500, { erros: [{ codigo: 'E999' }] }], [429, null], [400, null], [200, {}], new Error('caiu')]) await assert.rejects(s.emitir('x', cert), (e) => e.incerto); resp = [404, null]; assert.equal(await s.consultarDps('D', cert), null); assert.equal(await s.cancelada('1', cert), false); resp = [403, null]; await assert.rejects(s.consultarDps('D', cert), (e) => e.incerto);
  const { x } = await empresa({ sefin: s }); await assert.rejects(x.notas.emitir(x.c(), pedido(), 'q'), /certificado/); x.motor.guardarCertificado(x.c().id, cert, 'q'); const dps = []; s.emitir = async (d) => { dps.push(d); return { chave: '5'.repeat(50), xml: d }; }; assert.equal((await x.notas.emitir(x.c(), pedido(), 'q')).estado, 'emitida'); assert.match(dps[0], /versao="1.01"/); assert.match(dps[0], /<tpAmb>1</); conferirAssinatura(dps[0], 'infDPS');
  fixarRelogio('2027-01-05'); await assert.rejects(x.notas.emitir(x.c(), pedido({ data: '2027-01-05' }), 'q'), /2027/); assert.equal((await x.notas.emitir(x.c(), pedido({ data: '2026-12-30' }), 'q').catch((e) => e)).estado, 'emitida');
});
test('API: o dono emite só pela própria empresa; leitor não emite', async () => {
  const { x, id } = await empresa(), api = criarApi({ db: x.db, motor: x.motor, contas: {}, receita: x.rec, status: () => ({}), consultar: async () => ({ razao: 'ACHADO', endereco: END }), emSegundoPlano: () => {} }), uid = Number(x.db.rodar("INSERT INTO usuarios (email, papel, criado_em) VALUES ('dona@empresa.com', 'cliente', '2026')").lastInsertRowid), dona = { id: uid, papel: 'cliente', email: 'dona@empresa.com' }, ir = (metodo, caminho, usuario, corpo) => api.tratar({ metodo, caminho: '/api' + caminho, usuario, corpo });
  await assert.rejects(ir('POST', `/clientes/${id}/notas`, dona, pedido()), /não encontrado/); x.db.rodar('INSERT INTO acessos_portal VALUES (?,?)', uid, id); const n = await ir('POST', `/clientes/${id}/notas`, dona, pedido()); assert.equal(n.estado, 'emitida');
  assert.equal((await ir('GET', `/notas/${n.id}/pdf`, dona)).arquivo.conteudo.subarray(0, 5).toString(), '%PDF-'); assert.equal((await ir('GET', `/notas/${n.id}/xml`, dona)).arquivo.mime, 'application/xml'); assert.equal((await ir('GET', `/clientes/${id}/tomador/${T}`, dona)).nome, 'ACHADO'); assert.ok((await ir('GET', '/servicos', dona)).length > 280);
  const outra = { id: 999, papel: 'cliente', email: 'x' }; for (const [m, p] of [['GET', `/notas/${n.id}/pdf`], ['GET', `/notas/${n.id}/xml`], ['POST', `/notas/${n.id}/cancelar`], ['GET', `/clientes/${id}/notas`]]) await assert.rejects(ir(m, p, outra, {}), /não encontrad/); await assert.rejects(ir('POST', `/clientes/${id}/notas`, { id: 5, papel: 'leitor' }, pedido()), /não permite/);
});
