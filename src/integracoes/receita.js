// Operações de alto nível sobre o Integra Contador (real ou simulado), sempre em centavos.
import { centavos, decimal } from '../nucleo/dinheiro.js';
import { hoje } from '../nucleo/datas.js';
import { ErroSerpro } from './serpro.js';

const pa = (c) => c.replace('-', ''), d8 = (s) => (/^\d{8}/.test(s || '') ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null);
const um = (d) => (Array.isArray(d) ? d[0] : d) || {}, c = (v) => centavos(Number(v || 0));
export const COD_TRIBUTO = { 1001: 'IRPJ', 1002: 'CSLL', 1004: 'COFINS', 1005: 'PIS', 1006: 'CPP', 1007: 'ICMS', 1008: 'IPI', 1010: 'ISS' };
const COD = Object.fromEntries(Object.entries(COD_TRIBUTO).map(([k, v]) => [v, Number(k)]));
/** Último PA aceito pelo serviço TRANSDECLARACAO11 mapeado aqui. As atividades mudam em 01/2027 (Documentação de Apoio ao PGDAS-D 2027). */
export const ULTIMO_PA_PGDASD = '2026-12';

/** Código da atividade no PGDAS-D até 2026. */
export function idAtividade({ anexo, mercado, tratamentos = [], outroMunicipio }) {
  const ext = mercado === 'externo', st = tratamentos.includes('ICMS_ST') || tratamentos.includes('MONOFASICO');
  if (anexo === 'I') return ext ? 3 : st ? 2 : 1;
  if (anexo === 'II') return ext ? 6 : st ? 5 : 4;
  if (tratamentos.includes('LOCACAO')) return ext ? 8 : 7;
  if (tratamentos.includes('TRANSPORTE')) return ext ? 38 : 34;
  if (tratamentos.includes('ISS_FIXO')) return ext ? 28 : 9;
  const [outro, proprio, retido, exterior] = { FATOR_R: [10, 11, 12, 29], III: [13, 14, 15, 30], IV: [16, 17, 18, 31] }[anexo] || [];
  if (!proprio) throw new ErroSerpro(`O Anexo ${anexo} não tem atividade correspondente no PGDAS-D: use "Fator R"`);
  return ext ? exterior : tratamentos.includes('ISS_RETIDO') ? retido : outroMunicipio ? outro : proprio;
}

export class Receita {
  constructor(serpro) { this.api = serpro; this.simulado = serpro.simulado; }

  montarPgdasd({ cliente, comp, receitas, folhas, historico, retificadora, transmitir, comparar }) {
    const tot = (k) => receitas.filter((r) => (r.mercado === 'externo') === (k === 'externo')).reduce((a, r) => a + r.valor, 0), porAtv = new Map();
    for (const r of receitas) if (r.valor) { const id = idAtividade(r); porAtv.set(id, [...(porAtv.get(id) || []), r]); }
    const atividades = [...porAtv].map(([id, l]) => ({ idAtividade: id, valorAtividade: decimal(l.reduce((a, r) => a + r.valor, 0)), receitasAtividade: l.map((r) => {
      const t = r.tratamentos || [], q = [];
      if (t.includes('ICMS_ST')) q.push({ codigoTributo: COD.ICMS, id: 8 });
      if (t.includes('MONOFASICO')) q.push({ codigoTributo: COD.PIS, id: 9 }, { codigoTributo: COD.COFINS, id: 9 });
      return { valor: decimal(r.valor), ...(q.length ? { qualificacoesTributarias: q } : {}) };
    }) }));
    const fatorR = receitas.some((r) => r.anexo === 'FATOR_R' && r.valor);
    return { cnpjCompleto: cliente.cnpj, pa: Number(pa(comp)), indicadorTransmissao: !!transmitir, indicadorComparacao: !!comparar?.length,
      declaracao: { tipoDeclaracao: retificadora ? 2 : 1, receitaPaCompetenciaInterno: decimal(tot('interno')), receitaPaCompetenciaExterno: decimal(tot('externo')),
        ...(historico?.length ? { receitasBrutasAnteriores: historico.map((h) => ({ pa: Number(pa(h.comp)), valorInterno: decimal(h.interno), valorExterno: decimal(h.externo) })) } : {}),
        ...(fatorR ? { folhasSalario: folhas.map((f) => ({ pa: Number(pa(f.comp)), valor: decimal(f.valor) })) } : {}),
        estabelecimentos: [{ cnpjCompleto: cliente.cnpj, ...(atividades.length ? { atividades } : {}) }] },
      ...(comparar?.length ? { valoresParaComparacao: comparar } : {}) };
  }
  /** Cálculo oficial sem transmitir, ou transmissão que só passa se a Receita chegar aos mesmos valores. */
  async declarar(p) {
    if (p.comp > ULTIMO_PA_PGDASD) throw new ErroSerpro('O PGDAS-D 2027 usa outra API, ainda não publicada');
    const { dados } = await this.api.chamar(p.cliente, 'Declarar', 'PGDASD', 'TRANSDECLARACAO11', '1.0', this.montarPgdasd(p), { grava: !!p.transmitir });
    const d = um(dados), valores = (d.valoresDevidos || []).map((v) => ({ codigoTributo: Number(v.codigoTributo), valor: Number(v.valor) }));
    return { valores, tributos: Object.fromEntries(valores.map((v) => [COD_TRIBUTO[v.codigoTributo] || v.codigoTributo, c(v.valor)])), total: valores.reduce((a, v) => a + c(v.valor), 0), id: d.idDeclaracao || null,
      declaracao: d.declaracao ? Buffer.from(d.declaracao, 'base64') : null, recibo: d.recibo ? Buffer.from(d.recibo, 'base64') : null };
  }
  /** { 'AAAA-MM': { declarado, pago, das: [numero] } } do ano. */
  async situacaoPgdasd(cliente, ano) {
    const { dados } = await this.api.chamar(cliente, 'Consultar', 'PGDASD', 'CONSDECLARACAO13', '1.0', { anoCalendario: String(ano) });
    const raiz = dados?.declaracoesEntregues || dados?.DeclaracoesEntregues || dados || {}, r = {};
    for (const p of [].concat(raiz.periodos || raiz.periodo || [])) {
      const k = String(p.periodoApuracao || ''); if (!/^\d{6}$/.test(k)) continue;
      const ops = [].concat(p.operacoes || []);
      r[`${k.slice(0, 4)}-${k.slice(4)}`] = { declarado: ops.some((o) => o.indiceDeclaracao), numero: ops.findLast((o) => o.indiceDeclaracao)?.indiceDeclaracao?.numeroDeclaracao || null, pago: ops.some((o) => o.indiceDas?.dasPago === true), das: ops.filter((o) => o.indiceDas?.dasPago === true).map((o) => String(o.indiceDas.numeroDas)) };
    }
    return r;
  }
  lerDas(dados) {
    const d = um(dados), det = um(d.detalhamentoDas || d.detalhamento);
    if (!d.pdf || !det.numeroDocumento) throw new ErroSerpro('A resposta da Receita veio sem a guia');
    const barras = [].concat(det.codigoDeBarras || []).join('');
    return { pdf: Buffer.from(d.pdf, 'base64'), numero: String(det.numeroDocumento), vencimento: d8(det.dataVencimento), pagarAte: d8(det.dataLimiteAcolhimento), principal: c(det.valores?.principal), multa: c(det.valores?.multa), juros: c(det.valores?.juros), total: c(det.valores?.total), linha: barras.replace(/\D/g, '') || null };
  }
  async das(cliente, comp) { return this.lerDas((await this.api.chamar(cliente, 'Emitir', 'PGDASD', 'GERARDAS12', '1.0', { periodoApuracao: pa(comp) })).dados); }
  async dasMei(cliente, comp) { return this.lerDas((await this.api.chamar(cliente, 'Emitir', 'PGMEI', 'GERARDASPDF21', '1.0', { periodoApuracao: pa(comp) })).dados); }
  async darf(cliente, { comp, codigo, valor, vencimento, trimestral, descricao }) {
    const h = hoje(), T = (s) => s + 'T00:00:00', p = trimestral ? { tipoPA: 'TR', dataPA: `0${Math.ceil(Number(comp.slice(5)) / 3)}/${comp.slice(0, 4)}` } : { tipoPA: 'ME', dataPA: `${comp.slice(5)}/${comp.slice(0, 4)}` };
    const { dados } = await this.api.chamar(cliente, 'Emitir', 'SICALC', 'CONSOLIDARGERARDARF51', '2.9', { uf: cliente.uf, municipio: Number(cliente.cod_tom), codigoReceita: codigo, codigoReceitaExtensao: '01', ...p, vencimento: T(vencimento), valorImposto: decimal(valor), dataConsolidacao: T(h > vencimento ? h : vencimento), observacao: descricao });
    const d = um(dados), k = um(d.consolidado);
    if (!d.darf) throw new ErroSerpro('A resposta do Sicalc veio sem o DARF');
    return { pdf: Buffer.from(d.darf, 'base64'), numero: d.numeroDocumento ? String(d.numeroDocumento) : null, principal: valor, multa: c(k.valorMultaMora), juros: c(k.valorJuros), total: c(k.valorTotalConsolidado ?? decimal(valor)), vencimento, pagarAte: String(k.dataValidadeCalculo || '').slice(0, 10) || null, linha: null };
  }
  /** Guia da DCTFWeb já transmitida (folha fechada no eSocial). */
  async guiaDctfweb(cliente, comp) {
    const { dados } = await this.api.chamar(cliente, 'Emitir', 'DCTFWEB', 'GERARGUIA31', '1.0', { categoria: 'GERAL_MENSAL', anoPA: comp.slice(0, 4), mesPA: comp.slice(5) });
    const b = um(dados).PDFByteArrayBase64;
    if (!b) throw new ErroSerpro('A DCTFWeb não devolveu a guia');
    return Buffer.from(b, 'base64');
  }
  async novasMensagens(cliente) { const { dados } = await this.api.chamar(cliente, 'Monitorar', 'CAIXAPOSTAL', 'INNOVAMSG63', '1.0', null); return Number(um(dados?.conteudo || dados).indicadorMensagensNovas || 0); }
  async situacaoFiscal(cliente, dormir = (ms) => new Promise((r) => setTimeout(r, ms))) {
    const { dados } = await this.api.chamar(cliente, 'Apoiar', 'SITFIS', 'SOLICITARPROTOCOLO91', '2.0', null);
    if (!dados?.protocoloRelatorio) throw new ErroSerpro('A Receita não devolveu o protocolo do relatório');
    let espera = Number(dados.tempoEspera) || 3000;
    for (let i = 0; i < 6; i++) {
      await dormir(Math.min(espera, 20000));
      const r = await this.api.chamar(cliente, 'Emitir', 'SITFIS', 'RELATORIOSITFIS92', '2.0', { protocoloRelatorio: dados.protocoloRelatorio });
      if (r.dados?.pdf) return Buffer.from(r.dados.pdf, 'base64');
      espera = Number(r.dados?.tempoEspera) || 5000;
    }
    throw new ErroSerpro('O relatório de situação fiscal ainda não ficou pronto. Tente de novo em alguns minutos.');
  }
}
