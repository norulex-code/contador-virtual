// Integra Contador (Serpro): único canal oficial de máquina para PGDAS-D, PGMEI, Sicalc, DCTFWeb, SITFIS e Caixa Postal.
// OAuth2 com as chaves do contrato e mTLS com o e-CNPJ do escritório contratante.
import { pedir, json } from './http.js';
import { termoAssinado } from './termo.js';
import { hoje, somarDias } from '../nucleo/datas.js';

const AUTENTICACAO = 'https://autenticacao.sapi.serpro.gov.br/authenticate';
const GATEWAY = 'https://gateway.apiserpro.serpro.gov.br/integra-contador/v1';
export class ErroSerpro extends Error { constructor(m, { incerto = false, codigo = '', semAcesso = false } = {}) { super(m); Object.assign(this, { serpro: true, incerto, codigo, semAcesso }); } }

export class Serpro {
  /** escritorio: { key, cert, cnpj, titular }. certificadoDoCliente(cnpj) devolve { key, cert, cnpj, titular } ou null. */
  constructor({ consumerKey, consumerSecret, escritorio, certificadoDoCliente = () => null, pedirHttp = pedir }) {
    Object.assign(this, { consumerKey, consumerSecret, escritorio, certificadoDoCliente, pedirHttp, simulado: false });
    this.auth = null; this.termos = new Map();
  }
  async token(forcar = false) {
    if (!forcar && this.auth && Date.now() < this.auth.ate) return this.auth;
    const r = await this.pedirHttp(AUTENTICACAO, { metodo: 'POST', key: this.escritorio.key, cert: this.escritorio.cert, corpo: 'grant_type=client_credentials',
      cabecalhos: { authorization: 'Basic ' + Buffer.from(`${this.consumerKey}:${this.consumerSecret}`).toString('base64'), 'role-type': 'TERCEIROS', 'content-type': 'application/x-www-form-urlencoded' } });
    const j = json(r.corpo);
    if (r.status !== 200 || !j?.access_token) throw new ErroSerpro(`A autenticação no Serpro falhou (HTTP ${r.status})`);
    return (this.auth = { access: j.access_token, jwt: j.jwt_token || '', ate: Date.now() + Math.max(60, (j.expires_in || 1800) - 120) * 1000 });
  }
  /** Token do procurador, a partir do termo assinado com o certificado do cliente. */
  async termo(cli) {
    const c = this.termos.get(cli.cnpj);
    if (c && c.ate > Date.now()) return c.token;
    const h = hoje(), xml = termoAssinado({ contratante: { cnpj: this.escritorio.cnpj, nome: this.escritorio.titular }, autor: { cnpj: cli.cnpj, nome: cli.titular }, hoje: h, ate: somarDias(h, 30), key: cli.key, cert: cli.cert });
    const r = await this.requisitar('Apoiar', this.envelope(cli.cnpj, cli.cnpj, 'AUTENTICAPROCURADOR', 'ENVIOXMLASSINADO81', '1.0', { xml: Buffer.from(xml).toString('base64') }));
    let token = null, exp = null; // 304: o Serpro devolve no ETag o token que ainda vale
    if (r.status === 304) { token = /autenticar_procurador_token:([^"]+)/.exec(r.cabecalhos.etag || '')?.[1]; exp = r.cabecalhos.expires; }
    else { const d = typeof r.j?.dados === 'string' ? JSON.parse(r.j.dados || '{}') : r.j?.dados; token = d?.autenticar_procurador_token || r.j?.autenticar_procurador_token; exp = d?.data_hora_expiracao; }
    if (!token) throw new ErroSerpro('O Serpro não aceitou o termo de autorização assinado com o certificado do cliente: ' + this.mensagens(r.j), { semAcesso: true });
    this.termos.set(cli.cnpj, { token, ate: Math.min(Date.parse(exp) || Infinity, Date.now() + 6 * 3600e3) });
    return token;
  }
  envelope(autor, contribuinte, idSistema, idServico, versaoSistema, dados) {
    return { contratante: { numero: this.escritorio.cnpj, tipo: 2 }, autorPedidoDados: { numero: autor, tipo: 2 }, contribuinte: { numero: contribuinte, tipo: 2 },
      pedidoDados: { idSistema, idServico, versaoSistema, dados: dados == null ? '' : JSON.stringify(dados) } };
  }
  mensagens(j) { return (j?.mensagens || []).map((m) => `${m.codigo || ''} ${m.texto || ''}`.trim()).join(' | ') || j?.message || ''; }
  async requisitar(rota, corpo, extra = {}) {
    for (let i = 0; ; i++) {
      const t = await this.token(i > 0);
      const r = await this.pedirHttp(`${GATEWAY}/${rota}`, { metodo: 'POST', key: this.escritorio.key, cert: this.escritorio.cert, corpo: JSON.stringify(corpo), cabecalhos: { authorization: 'Bearer ' + t.access, jwt_token: t.jwt, 'content-type': 'application/json', ...extra } });
      if (r.status === 401 && i === 0) continue;
      return { ...r, j: json(r.corpo) };
    }
  }
  /** cliente: { cnpj, acesso: 'procuracao' | 'certificado' }. grava: a chamada altera algo na Receita. */
  async chamar(cliente, rota, sistema, servico, versao, dados, { grava = false } = {}) {
    const extra = {}; let autor = this.escritorio.cnpj;
    if (cliente.acesso === 'certificado') {
      const c = this.certificadoDoCliente(cliente.cnpj);
      if (!c) throw new ErroSerpro('O certificado do cliente não está cadastrado', { semAcesso: true });
      autor = cliente.cnpj; extra.autenticar_procurador_token = await this.termo(c);
    }
    let r;
    try { r = await this.requisitar(rota, this.envelope(autor, cliente.cnpj, sistema, servico, versao, dados), extra); }
    catch (e) { if (e.rede) throw new ErroSerpro(e.message, { incerto: grava && e.enviado }); throw e; }
    const msg = this.mensagens(r.j);
    if (r.status >= 400 || !r.j || Number(r.j.status) >= 400) {
      const semAcesso = r.status === 403 || /AcessoNegado|procura[cç][aã]o/i.test(msg);
      throw new ErroSerpro(msg || `O Serpro respondeu HTTP ${r.status}`, { incerto: grava && (r.status >= 500 || !r.j || /ISN_031/.test(msg)), codigo: /MSG_\w+/.exec(msg)?.[0] || '', semAcesso });
    }
    let d = r.j.dados;
    if (typeof d === 'string' && d) { try { d = JSON.parse(d); } catch { /* texto puro */ } }
    return { dados: d, mensagens: msg };
  }
}
