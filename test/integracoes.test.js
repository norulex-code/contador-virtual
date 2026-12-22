import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash, createVerify, X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import { once } from 'node:events';
import { criarCofre } from '../src/integracoes/cofre.js';
import { abrirPfx } from '../src/integracoes/certificado.js';
import { termoAssinado } from '../src/integracoes/termo.js';
import { Serpro, ErroSerpro } from '../src/integracoes/serpro.js';
import { Receita, idAtividade } from '../src/integracoes/receita.js';
import { criarSmtp, emailValido } from '../src/integracoes/smtp.js';
import { lerNfe, lerNfse, exigirXml } from '../src/integracoes/xml.js';
import { deBrasilApi, regimeDoCadastro } from '../src/integracoes/cadastro.js';
import { ambiente, CNPJ } from './apoio/ambiente.js';

const dir = mkdtempSync(join(tmpdir(), 'cv-')); after(() => rmSync(dir, { recursive: true }));
function pfx(cnpj, senha = 'segredo') {
  const f = (x) => join(dir, cnpj + x), o = { stdio: 'pipe' };
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('.key'), '-out', f('.crt'), '-days', '300', '-subj', `/C=BR/O=ICP-Brasil/CN=EMPRESA TESTE LTDA:${cnpj}`, '-addext', 'subjectAltName=DNS:localhost'], o);
  execFileSync('openssl', ['pkcs12', '-export', '-inkey', f('.key'), '-in', f('.crt'), '-out', f('.pfx'), '-passout', 'pass:' + senha], o); return readFileSync(f('.pfx'));
}
const A = CNPJ(1), arq = pfx(A), cert = abrirPfx(arq, 'segredo');

test('certificado A1: lê titular e CNPJ, recusa senha errada', () => { assert.equal(cert.cnpj, A); assert.equal(cert.titular, 'EMPRESA TESTE LTDA'); assert.throws(() => abrirPfx(arq, 'errada'), /senha/); assert.throws(() => abrirPfx(randomBytes(500), ''), /certificado/); });
test('cofre: ida e volta; conteúdo adulterado ou de outro cliente não abre', () => { const c = criarCofre(randomBytes(32).toString('base64')), x = c.fechar('chave', 'cert:1'); assert.equal(c.abrir(x, 'cert:1'), 'chave'); assert.throws(() => c.abrir(x, 'cert:2')); const b = Buffer.from(x, 'base64'); b[30] ^= 1; assert.throws(() => c.abrir(b.toString('base64'), 'cert:1')); assert.throws(() => criarCofre('curta')); });
test('certificado do cliente fica cifrado no banco e volta inteiro', async () => { const x = ambiente(), id = await x.motor.cadastrar({ certificado: cert, email: 'a@b.com' }, 't'), l = x.db.um('SELECT * FROM certificados'); assert.ok(!l.cofre.includes('PRIVATE')); assert.equal(x.motor.cofreDe(A).key, cert.key); assert.equal(x.motor.dados.cliente(id).acesso, 'certificado'); });
test('termo de autorização: resumo e assinatura conferem', () => {
  const x = termoAssinado({ contratante: { cnpj: CNPJ(9), nome: 'Escritório & Cia' }, autor: { cnpj: A, nome: cert.titular }, hoje: '2026-11-10', ate: '2026-12-10', key: cert.key, cert: cert.cert });
  const sem = x.replace(/^<\?xml[^>]*\?>/, '').replace(/<Signature [\s\S]*<\/Signature>/, ''); assert.equal(/<DigestValue>(.*?)</.exec(x)[1], createHash('sha256').update(sem).digest('base64'));
  const si = /<SignedInfo>[\s\S]*<\/SignedInfo>/.exec(x)[0].replace('<SignedInfo>', '<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">'); assert.ok(createVerify('RSA-SHA256').update(si).verify(new X509Certificate(cert.cert).publicKey, /<SignatureValue>(.*?)</.exec(x)[1], 'base64'));
  assert.ok(x.includes('Escritório &amp; Cia'));
});
const resp = (status, o, cabecalhos = {}) => ({ status, cabecalhos, corpo: Buffer.from(JSON.stringify(o)) });
function serpro(f, extra = {}) { const ch = []; const s = new Serpro({ consumerKey: 'k', consumerSecret: 's', escritorio: { ...cert, cnpj: CNPJ(9) }, certificadoDoCliente: (c) => (c === A ? cert : null), pedirHttp: async (u, o) => { if (u.includes('authenticate')) return resp(200, { access_token: 'T', jwt_token: 'J', expires_in: 3600 }); const b = JSON.parse(o.corpo); ch.push({ u, b, h: o.cabecalhos }); return f(b, o, u); }, ...extra }); return { s, ch }; }
test('Serpro por procuração: autor é o escritório; por certificado: termo e token do procurador', async () => {
  const { s, ch } = serpro((b) => resp(200, { status: 200, dados: JSON.stringify(b.pedidoDados.idServico === 'ENVIOXMLASSINADO81' ? { autenticar_procurador_token: 'PROC' } : { x: 1 }) }));
  assert.deepEqual((await s.chamar({ cnpj: A, acesso: 'procuracao' }, 'Consultar', 'PGDASD', 'S', '1.0', { a: 1 })).dados, { x: 1 }); assert.equal(ch[0].b.autorPedidoDados.numero, CNPJ(9)); assert.equal(ch[0].b.contribuinte.numero, A); assert.equal(ch[0].h.jwt_token, 'J');
  await s.chamar({ cnpj: A, acesso: 'certificado' }, 'Consultar', 'PGDASD', 'S', '1.0', {}); await s.chamar({ cnpj: A, acesso: 'certificado' }, 'Consultar', 'PGDASD', 'S', '1.0', {}); assert.equal(ch.length, 4); assert.equal(ch[3].b.autorPedidoDados.numero, A); assert.equal(ch[3].h.autenticar_procurador_token, 'PROC');
  await assert.rejects(s.chamar({ cnpj: CNPJ(3), acesso: 'certificado' }, 'Consultar', 'P', 'S', '1', {}), (e) => e.semAcesso);
});
test('Serpro: erros de acesso, recusas e respostas incertas são distinguidos', async () => {
  const c = { cnpj: A, acesso: 'procuracao' }, falha = async (f, o) => { try { await serpro(f).s.chamar(c, 'Declarar', 'P', 'S', '1', {}, o); } catch (e) { assert.ok(e instanceof ErroSerpro); return e; } assert.fail('não falhou'); };
  assert.equal((await falha(() => resp(403, { mensagens: [{ codigo: '[AcessoNegado-ICGERENCIADOR-022]', texto: 'Sem procuração' }] }))).semAcesso, true);
  assert.equal((await falha(() => resp(400, { mensagens: [{ codigo: 'x', texto: 'valor inválido' }] }), { grava: true })).incerto, false); assert.equal((await falha(() => resp(504, {}), { grava: true })).incerto, true); assert.equal((await falha(() => resp(504, {}))).incerto, false);
  const rede = (enviado) => () => { throw Object.assign(new Error('caiu'), { rede: true, enviado }); }; assert.equal((await falha(rede(true), { grava: true })).incerto, true); assert.equal((await falha(rede(false), { grava: true })).incerto, false);
});
test('PGDAS-D: corpo da declaração, comparação e leitura da resposta e do DAS', async () => {
  const pdf = Buffer.from('%PDF-1.4').toString('base64'), { s, ch } = serpro((b) => resp(200, { status: 200, dados: JSON.stringify(b.pedidoDados.idServico === 'GERARDAS12' ? [{ pdf, detalhamentoDas: { numeroDocumento: '07', dataVencimento: '20261120', dataLimiteAcolhimento: '20261120', valores: { principal: 10.5, multa: 0, juros: 0, total: 10.5 }, codigoDeBarras: ['8581', '0000'] } }] : [{ idDeclaracao: '1', valoresDevidos: [{ codigoTributo: 1006, valor: 1.1 }, { codigoTributo: 1010, valor: 2.2 }] }]) })), r = new Receita(s), c = { cnpj: A, acesso: 'procuracao' };
  const x = await r.declarar({ cliente: c, comp: '2026-10', receitas: [{ anexo: 'III', valor: 10000, mercado: 'interno', tratamentos: [] }, { anexo: 'III', valor: 5000, mercado: 'interno', tratamentos: ['ISS_RETIDO'] }], folhas: [], transmitir: true, comparar: [{ codigoTributo: 1006, valor: 1.1 }] });
  const d = JSON.parse(ch[0].b.pedidoDados.dados); assert.equal(d.pa, 202610); assert.equal(d.indicadorTransmissao, true); assert.equal(d.indicadorComparacao, true); assert.equal(d.declaracao.receitaPaCompetenciaInterno, 150); assert.deepEqual(d.declaracao.estabelecimentos[0].atividades.map((a) => a.idAtividade), [14, 15]); assert.equal(x.total, 330);
  const g = await r.das(c, '2026-10'); assert.equal(g.total, 1050); assert.equal(g.vencimento, '2026-11-20'); assert.equal(g.linha, '85810000'); assert.equal(idAtividade({ anexo: 'I', mercado: 'interno', tratamentos: ['ICMS_ST'] }), 2);
});
test('SMTP com TLS: mensagem, anexo e recusa do servidor', async () => {
  const recebido = []; let recusar = false; const s = tls.createServer({ key: cert.key, cert: cert.cert }, (c) => { let dados = false, buf = ''; c.write('220 oi\r\n'); c.on('error', () => {}); c.on('data', (d) => { buf += d; for (;;) { const f = dados ? '\r\n.\r\n' : '\r\n', i = buf.indexOf(f); if (i < 0) break; const l = buf.slice(0, i); buf = buf.slice(i + f.length); recebido.push(l); if (dados) { dados = false; c.write('250 ok\r\n'); } else if (l === 'DATA') { dados = true; c.write('354 vai\r\n'); } else c.write(l.startsWith('EHLO') ? '250-x\r\n250 AUTH PLAIN\r\n' : l.startsWith('AUTH') ? '235 ok\r\n' : l.startsWith('RCPT') && recusar ? '550 nao existe\r\n' : l === 'QUIT' ? '221 tchau\r\n' : '250 ok\r\n'); } }); });
  s.listen(0, '127.0.0.1'); await once(s, 'listening');
  try {
    const enviar = criarSmtp({ host: 'localhost', porta: s.address().port, direto: true, usuario: 'u', senha: 's', de: 'de@x.com', nomeDe: 'Escritório', ca: cert.cert });
    await enviar({ para: 'a@b.com', assunto: 'Guia de março\r\nBcc: x@y.com', texto: 'Olá', html: '<p>Olá</p>', anexos: [{ nome: 'DAS.pdf', mime: 'application/pdf', conteudo: Buffer.from('%PDF-') }] });
    const m = recebido.find((l) => l.startsWith('From:')); assert.ok(!/^Bcc:/m.test(m)); assert.match(m, /filename="DAS.pdf"/); assert.ok(m.includes(Buffer.from('Olá').toString('base64')));
    recusar = true; await assert.rejects(enviar({ para: 'a@b.com', assunto: 'x', texto: 'x', html: 'x' }), /550/); await assert.rejects(enviar({ para: 'a@b.com>\r\nRCPT TO:<z@z.com', assunto: 'x', texto: '', html: '' }), /inválido/);
  } finally { s.close(); }
  assert.equal(emailValido('a@b'), false);
});
const nfe = (o = {}) => `<nfeProc><NFe><infNFe Id="NFe${'3'.repeat(44)}"><ide><mod>55</mod><nNF>7</nNF><dhEmi>2026-10-05T10:00:00-03:00</dhEmi><tpNF>1</tpNF><idDest>1</idDest><tpAmb>1</tpAmb><finNFe>${o.fin || 1}</finNFe></ide><emit><CNPJ>${o.cnpj || A}</CNPJ></emit><dest><CNPJ>${CNPJ(5)}</CNPJ><xNome>Loja &amp; Cia</xNome></dest>
<det nItem="1"><prod><CFOP>5102</CFOP><vProd>100.00</vProd><vDesc>10.00</vDesc></prod><imposto><ICMS><CSOSN>102</CSOSN></ICMS></imposto></det><det nItem="2"><prod><CFOP>5405</CFOP><vProd>50.00</vProd></prod><imposto><ICMS><CSOSN>500</CSOSN></ICMS></imposto></det><det nItem="3"><prod><CFOP>5910</CFOP><vProd>30.00</vProd></prod></det></infNFe></NFe><protNFe><infProt><cStat>100</cStat></infProt></protNFe></nfeProc>`;
test('NF-e: separa venda, substituição tributária e bonificação', () => { const n = lerNfe(nfe()); assert.deepEqual([n.normal, n.st, n.ignorado, n.comp, n.tomador], [9000, 5000, 3000, '2026-10', 'Loja & Cia']); assert.equal(lerNfe('<x/>'), null); assert.throws(() => exigirXml('<!DOCTYPE x [<!ENTITY a "b">]>')); });
test('NFS-e: valor, competência e ISS retido', () => { const n = lerNfse(`<NFSe><infNFSe Id="NFS123"><nNFSe>9</nNFSe><emit><CNPJ>${A}</CNPJ></emit><DPS><infDPS><dCompet>2026-10-31</dCompet><toma><xNome>T</xNome></toma><vServ>1500.00</vServ><tribISSQN>1</tribISSQN><tpRetISSQN>2</tpRetISSQN></infDPS></DPS></infNFSe></NFSe>`); assert.deepEqual([n.chave, n.valor, n.comp, n.issRetido, n.mercado], ['123', 150000, '2026-10', true, 'interno']); });
test('NFS-e nacional: importa por NSU uma vez, cancela e ignora nota recebida', async () => {
  const x1 = (id, emit, v) => `<NFSe><infNFSe Id="NFS${id}"><emit><CNPJ>${emit}</CNPJ></emit><DPS><infDPS><dCompet>2026-10-10</dCompet><vServ>${v}</vServ></infDPS></DPS></infNFSe></NFSe>`;
  const lote = [{ nsu: 1, chave: '11', tipo: 'NFSE', xml: x1('11', A, '100.00') }, { nsu: 2, chave: '22', tipo: 'NFSE', xml: x1('22', CNPJ(7), '900.00') }, { nsu: 3, chave: '33', tipo: 'NFSE', xml: x1('33', A, '50.00') }, { nsu: 4, chave: '33', tipo: 'EVENTO', xml: '<evento><e101101 ></e101101><chNFSe>33</chNFSe></evento>' }];
  const x = ambiente({ cadastro: { cnae: '6920601' }, baixarNfse: async ({ nsu }) => lote.filter((d) => d.nsu > nsu) }), id = await x.motor.cadastrar({ certificado: cert, email: 'a@b.com' }, 't'); await x.motor.sincronizarNfse(id); await x.motor.sincronizarNfse(id, true);
  assert.equal(x.motor.dados.documentos(x.motor.dados.cliente(id), '2026-10')[0].valor, 10000); assert.equal(x.motor.dados.cliente(id).nsu_nfse, 4);
});
test('cadastro público: regime a partir das opções do Simples e do MEI', () => { const j = deBrasilApi({ razao_social: 'X', cnae_fiscal: 111301, codigo_municipio: 7107, opcao_pelo_simples: true, opcao_pelo_mei: false }); assert.equal(j.cnae, '0111301'); assert.equal(regimeDoCadastro(j), 'SIMPLES'); assert.equal(regimeDoCadastro({ simples: null, mei: null }), 'INDEFINIDO'); });
