// Lucro Presumido: Lei 9.249/1995, arts. 15 e 20; Lei 9.430/1996, art. 25; LC 224/2025 (acréscimo de 10% na presunção).
import { aplicar, soma, mulDiv } from '../nucleo/dinheiro.js';
import { trimestre, fimDeTrimestre, mesesDoTrimestre } from '../nucleo/datas.js';
import { ibsCbs } from './parametros.js';

export const PRESUNCAO = {
  COMERCIO: { nome: 'Comércio, indústria e transporte de cargas', irpj: 8, csll: 12 },
  COMBUSTIVEL: { nome: 'Revenda de combustíveis', irpj: 1.6, csll: 12 },
  PASSAGEIROS: { nome: 'Transporte de passageiros', irpj: 16, csll: 12 },
  HOSPITALAR: { nome: 'Serviços hospitalares (com requisitos da Anvisa)', irpj: 8, csll: 12 },
  SERVICOS: { nome: 'Serviços em geral', irpj: 32, csll: 32 },
};
const adicional = (base, meses = 3) => aplicar(Math.max(0, base - 20_000_00 * meses), 10);
export const irpjCsll = (bIr, bCs, ret = {}) => {
  const irpj = aplicar(bIr, 15), ad = adicional(bIr), csll = aplicar(bCs, 9);
  return { baseIrpj: bIr, baseCsll: bCs, irpj, adicional: ad, irpjTotal: Math.max(0, irpj + ad - (ret.irpj || 0)), csll: Math.max(0, csll - (ret.csll || 0)) };
};

/** PIS/Cofins do mês até 2026; CBS/IBS do regime regular desde 2027. */
export function consumoMensal({ comp, receita, exportacao = 0, creditos = 0, naoCumulativo = false }) {
  const tributavel = Math.max(0, receita - exportacao), novo = ibsCbs(comp);
  if (novo) {
    const d = (p) => Math.max(0, aplicar(tributavel, p) - aplicar(creditos, p));
    return { CBS: d(novo.cbs), IBS: d(novo.ibs), aliquotas: novo, base: tributavel, creditos };
  }
  const [a, b] = naoCumulativo ? [1.65, 7.6] : [0.65, 3], c = naoCumulativo ? creditos : 0;
  return { PIS: Math.max(0, aplicar(tributavel, a) - aplicar(c, a)), COFINS: Math.max(0, aplicar(tributavel, b) - aplicar(c, b)), base: tributavel, creditos: c };
}

/**
 * @param {Record<string,{receitas:Record<string,number>, exportacao?:number, outras?:number}>} e.meses receita por atividade de presunção
 * @param {number} [e.sobraLimite] parte não usada, nos trimestres anteriores do ano, do limite de R$ 1,25 milhão por trimestre
 */
export function apurarPresumido({ comp, meses, retencoes = {}, sobraLimite = 0, issAliquota = 0, receitaServicos = 0 }) {
  const m = meses[comp], total = soma(Object.values(m.receitas)), avisos = [];
  const mensal = consumoMensal({ comp, receita: total, exportacao: m.exportacao });
  if (mensal.CBS !== undefined) avisos.push('CBS e IBS apurados pela alíquota-padrão, sem reduções setoriais nem créditos. A apuração assistida da Receita prevalece.');
  const iss = aplicar(receitaServicos, issAliquota);
  let trimestral = null;
  if (fimDeTrimestre(comp)) {
    const doTri = mesesDoTrimestre(comp), rec = {};
    for (const c of doTri) for (const [k, v] of Object.entries(meses[c]?.receitas || {})) rec[k] = (rec[k] || 0) + v;
    const bruta = soma(Object.values(rec)), outras = soma(doTri.map((c) => meses[c]?.outras || 0));
    const bIr = soma(Object.entries(rec).map(([k, v]) => aplicar(v, PRESUNCAO[k].irpj))), bCs = soma(Object.entries(rec).map(([k, v]) => aplicar(v, PRESUNCAO[k].csll)));
    // LC 224/2025: 10% a mais na presunção da parcela acima de R$ 5 mi/ano (R$ 1,25 mi por trimestre), IRPJ desde 01/2026 e CSLL desde 04/2026.
    const excedente = comp >= '2026-01' ? Math.max(0, bruta - 1_250_000_00 - sobraLimite) : 0;
    const acr = (b) => (excedente ? mulDiv(aplicar(b, 10), excedente, bruta) : 0);
    const aIr = acr(bIr), aCs = comp >= '2026-04' ? acr(bCs) : 0;
    if (excedente) avisos.push('Aplicado o acréscimo de 10% na presunção (LC 224/2025) sobre a receita acima do limite trimestral. Há discussão judicial: verifique se a empresa tem decisão favorável.');
    trimestral = { trimestre: trimestre(comp), receita: bruta, outras, excedente, acrescimoIrpj: aIr, acrescimoCsll: aCs, ...irpjCsll(bIr + aIr + outras, bCs + aCs + outras, retencoes) };
  }
  const tributos = { ...(mensal.CBS !== undefined ? { CBS: mensal.CBS, IBS: mensal.IBS } : { PIS: mensal.PIS, COFINS: mensal.COFINS }), ISS: iss, IRPJ: trimestral?.irpjTotal || 0, CSLL: trimestral?.csll || 0 };
  return { regime: 'PRESUMIDO', comp, receita: total, mensal, trimestral, tributos, total: soma(Object.values(tributos)), avisos };
}
