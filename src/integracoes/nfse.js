// Emissão e cancelamento da NFS-e nacional: monta a DPS, assina com o A1 da empresa e fala com o SEFIN Nacional.
// Leiautes 1.01 (produção) e 1.02 (produção restrita e /v2). O XML já nasce na forma canônica: a assinatura depende disso.
import zlib from 'node:zlib';
import { createHash, createSign, X509Certificate } from 'node:crypto';
import { pedir as pedirHttp, json } from './http.js';
const NS = 'http://www.sped.fazenda.gov.br/nfse', DS = 'http://www.w3.org/2000/09/xmldsig#', C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315', APP = 'ContadorPessoal-1.0';
const BASES = { teste: 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional', producao: 'https://sefin.nfse.gov.br/SefinNacional', 'producao-1.02': 'https://sefin.nfse.gov.br/v2' };
/** Uma linha só, sem caracteres que o XML ou o emissor nacional recusam. */
export const limpo = (s, max = 2000) => [...String(s ?? '').normalize('NFC').replace(/[\s\u00a0]+/g, ' ').replace(/[^\x20-\x7e\u00a1-\u2fff\u3000-\ud7ff\uf900-\ufffd]/g, '').trim()].slice(0, max).join('').trim();
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const t = (n, v) => (v === null || v === undefined || v === '' ? '' : `<${n}>${esc(v)}</${n}>`), g = (n, ...x) => `<${n}>${x.join('')}</${n}>`;
const din = (c) => (c / 100).toFixed(2);

export const idDps = ({ municipio, cnpj, serie, numero }) => `DPS${municipio}2${cnpj}${String(serie).padStart(5, '0')}${String(numero).padStart(15, '0')}`;
/** `n`: { teste, cnpj, municipio, mei, im, serie, numero, emissao, data, tomador, servico, codigoMunicipal, descricao, localPrestacao, valor, issRetido, aliquota, cargaSimples } */
export function montarDps(n, versao) {
  const v2 = versao !== '1.01', id = idDps(n), to = n.tomador, e = to?.endereco;
  const cod = [t('cTribNac', n.servico), t('cTribMun', n.codigoMunicipal)], des = t('xDescServ', limpo(n.descricao));
  const inf = [t('tpAmb', n.teste ? 2 : 1), t('dhEmi', n.emissao), t('verAplic', APP), t('serie', n.serie), t('nDPS', n.numero), t('dCompet', n.data), t('tpEmit', 1), v2 && t('finNFSe', 0), t('cLocEmi', n.municipio),
    g('prest', t('CNPJ', n.cnpj), t('IM', n.im), g('regTrib', t('opSimpNac', n.mei ? 2 : 3), n.mei ? '' : t('regApTribSN', 1), t('regEspTrib', 0))),
    to && g('toma', t(to.doc.length === 14 ? 'CNPJ' : 'CPF', to.doc), t('xNome', limpo(to.nome, 300)), e ? g('end', g('endNac', t('cMun', e.municipio), t('CEP', e.cep)), t('xLgr', limpo(e.logradouro, 255)), t('nro', limpo(e.numero, 60) || 'S/N'), t('xCpl', limpo(e.complemento, 156)), t('xBairro', limpo(e.bairro, 60) || 'NAO INFORMADO')) : '', t('email', to.email)),
    v2 && t('indDest', 0),
    g('serv', g('locPrest', t('cLocPrestacao', n.localPrestacao || n.municipio)), g('cServ', ...cod, des)),
    g('valores', g('vServPrest', t('vServ', din(n.valor))), g('trib', g('tribMun', t('tribISSQN', 1), t('tpRetISSQN', n.issRetido ? 2 : 1), n.issRetido ? t('pAliq', Number(n.aliquota).toFixed(2)) : ''), g('totTrib', n.mei ? t('indTotTrib', 0) : t('pTotTribSN', Number(n.cargaSimples).toFixed(2)))))];
  return { id, versao, raiz: 'DPS', tag: 'infDPS', corpo: inf.filter(Boolean).join('') };
}
export function montarCancelamento({ teste, cnpj, chave, quando, motivo, texto }, versao) {
  return { id: `PRE${chave}101101`, versao, raiz: 'pedRegEvento', tag: 'infPedReg', corpo: [t('tpAmb', teste ? 2 : 1), t('verAplic', APP), t('dhEvento', quando), t('CNPJAutor', cnpj), t('chNFSe', chave), g('e101101', t('xDesc', 'Cancelamento de NFS-e'), t('cMotivo', motivo), t('xMotivo', limpo(texto, 255)))].join('') };
}
/** XMLDSig envelopada, RSA-SHA256. Sem certificado (só na simulação), devolve o XML sem assinatura. */
export function assinar({ id, versao, raiz, tag, corpo }, cred) {
  let assinatura = '';
  if (cred) {
    const digest = createHash('sha256').update(`<${tag} xmlns="${NS}" Id="${id}">${corpo}</${tag}>`, 'utf8').digest('base64');
    const info = (ns) => `<SignedInfo${ns}><CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod><SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></SignatureMethod><Reference URI="#${id}"><Transforms><Transform Algorithm="${DS}enveloped-signature"></Transform><Transform Algorithm="${C14N}"></Transform></Transforms><DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></DigestMethod><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;
    const s = createSign('RSA-SHA256').update(info(` xmlns="${DS}"`), 'utf8').sign(cred.key, 'base64');
    assinatura = `<Signature xmlns="${DS}">${info('')}<SignatureValue>${s}</SignatureValue><KeyInfo><X509Data><X509Certificate>${new X509Certificate(cred.cert).raw.toString('base64')}</X509Certificate></X509Data></KeyInfo></Signature>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><${raiz} xmlns="${NS}" versao="${versao}"><${tag} Id="${id}">${corpo}</${tag}>${assinatura}</${raiz}>`;
}

/** `incerto`: não se sabe se o pedido foi aceito; é obrigatório consultar antes de repetir. */
export class ErroNfse extends Error { constructor(m, { incerto = false, codigos = [] } = {}) { super(m); Object.assign(this, { nfse: true, incerto, codigos }); } }
const zip = (x) => zlib.gzipSync(Buffer.from(x, 'utf8')).toString('base64'), unzip = (b) => zlib.gunzipSync(Buffer.from(b, 'base64'), { maxOutputLength: 5e6 }).toString('utf8');
export class Sefin {
  constructor({ teste, versao, pedir = pedirHttp }) { Object.assign(this, { teste, versao, pedir, exigeCertificado: true, base: teste ? BASES.teste : BASES[versao === '1.01' ? 'producao' : 'producao-1.02'] }); }
  async ir(metodo, caminho, cred, corpo) {
    let r; try { r = await this.pedir(this.base + caminho, { metodo, key: cred.key, cert: cred.cert, limite: 45_000, ...(corpo ? { corpo: JSON.stringify(corpo), cabecalhos: { 'content-type': 'application/json' } } : {}) }); } catch (e) { throw new ErroNfse(e.message, { incerto: true }); }
    return { status: r.status, j: json(r.corpo) };
  }
  falha({ status, j }) {
    const l = [j?.erros ?? j?.erro ?? []].flat().filter(Boolean), cod = l.map((e) => e.codigo || e.Codigo).filter(Boolean), m = l.map((e) => [e.codigo || e.Codigo, [e.descricao || e.Descricao || e.mensagem, e.complemento || e.Complemento].filter(Boolean).join(' ')].filter(Boolean).join(': ')).join(' | ');
    if (status >= 400 && status < 500 && ![408, 429].includes(status) && (l.length || [401, 403].includes(status))) return new ErroNfse(m || 'O sistema nacional não aceitou o certificado da empresa', { codigos: cod });
    return new ErroNfse(m || `O sistema nacional da NFS-e respondeu HTTP ${status}`, { incerto: true, codigos: cod });
  }
  async emitir(xml, cred) {
    const r = await this.ir('POST', '/nfse', cred, { dpsXmlGZipB64: zip(xml) });
    if (r.status < 300 && r.j?.chaveAcesso) return { chave: r.j.chaveAcesso, xml: r.j.nfseXmlGZipB64 ? unzip(r.j.nfseXmlGZipB64) : (await this.baixar(r.j.chaveAcesso, cred)) };
    throw this.falha(r);
  }
  /** Chave da nota gerada por uma DPS, ou null se ela nunca chegou. */
  async consultarDps(id, cred) { const r = await this.ir('GET', '/dps/' + id, cred); if (r.status === 200 && r.j?.chaveAcesso) return r.j.chaveAcesso; if (r.status === 404) return null; throw new ErroNfse(this.falha(r).message, { incerto: true }); }
  async baixar(chave, cred) { const r = await this.ir('GET', '/nfse/' + chave, cred); if (r.status === 200 && r.j?.nfseXmlGZipB64) return unzip(r.j.nfseXmlGZipB64); throw new ErroNfse(this.falha(r).message, { incerto: true }); }
  async cancelar(chave, xml, cred) { const r = await this.ir('POST', `/nfse/${chave}/eventos`, cred, { pedidoRegistroEventoXmlGZipB64: zip(xml) }); if (r.status >= 300) throw this.falha(r); return { xml: r.j?.eventoXmlGZipB64 ? unzip(r.j.eventoXmlGZipB64) : null }; }
  async cancelada(chave, cred) { const r = await this.ir('GET', `/nfse/${chave}/eventos/101101/1`, cred); if (r.status === 200) return true; if (r.status === 404) return false; throw new ErroNfse(this.falha(r).message, { incerto: true }); }
}

/** Mesmo contrato, sem comunicação externa. A chave começa com 9999999: nenhum município tem esse código. */
export class SefinSimulada {
  constructor(db) { Object.assign(this, { db, teste: true, simulada: true, versao: '1.02', exigeCertificado: false, falhas: {}, chamadas: [] }); }
  passo(n) { this.chamadas.push(n); const f = this.falhas[n]; if (f) delete this.falhas[n]; if (f && !f.depois) throw f.erro; return () => { if (f) throw f.erro; }; }
  async emitir(xml) {
    const fim = this.passo('emitir'), id = /Id="(DPS\w+)"/.exec(xml)[1], k = 'nfse:' + id, um = (n) => new RegExp(`<${n}>([^<]*)`).exec(xml)[1];
    if (this.db.config(k)) throw new ErroNfse('E0014: Esta DPS já gerou uma nota', { codigos: ['E0014'] });
    const n = Number(this.db.config('nfse:seq', '0')) + 1, chave = '9999999' + createHash('sha256').update(id).digest('hex').replace(/\D/g, '').padEnd(30, '7').slice(0, 30) + String(n).padStart(13, '0'), dps = xml.replace(/^<\?[^>]*>/, '').replace(` xmlns="${NS}"`, '');
    const nota = `<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="${NS}" versao="${this.versao}"><infNFSe Id="NFS${chave}"><nNFSe>${n}</nNFSe><dhProc>${um('dhEmi')}</dhProc><emit><CNPJ>${um('CNPJ')}</CNPJ></emit>${dps}</infNFSe></NFSe>`;
    this.db.gravarConfig('nfse:seq', n); this.db.gravarConfig(k, chave); this.db.gravarConfig('nfse:' + chave, nota); fim(); return { chave, xml: nota };
  }
  async consultarDps(id) { this.passo('consultarDps')(); return this.db.config('nfse:' + id); }
  async baixar(chave) { this.passo('baixar')(); return this.db.config('nfse:' + chave); }
  async cancelar(chave) { const fim = this.passo('cancelar'); this.db.gravarConfig('nfse:canc:' + chave, '1'); fim(); return { xml: null }; }
  async cancelada(chave) { this.passo('cancelada')(); return this.db.config('nfse:canc:' + chave) === '1'; }
}
