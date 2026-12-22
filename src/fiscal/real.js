// Lucro Real trimestral: DL 1.598/1977, Lei 9.430/1996, art. 1º; compensação limitada a 30% (Lei 9.065/1995, arts. 15 e 16).
import { aplicar, soma } from '../nucleo/dinheiro.js';
import { fimDeTrimestre, mesesDoTrimestre, trimestre } from '../nucleo/datas.js';
import { consumoMensal, irpjCsll } from './presumido.js';

/** meses[comp]: { receita, exportacao, deducoes, custos, despesas, adicoes, exclusoes, creditos } em centavos. */
export function apurarReal({ comp, meses, prejuizo = 0, baseNegativa = 0, retencoes = {}, issAliquota = 0, receitaServicos = 0 }) {
  const m = meses[comp], avisos = [];
  const mensal = consumoMensal({ comp, receita: m.receita, exportacao: m.exportacao, creditos: m.creditos, naoCumulativo: true });
  let trimestral = null;
  if (fimDeTrimestre(comp)) {
    const s = (k) => soma(mesesDoTrimestre(comp).map((c) => meses[c]?.[k] || 0));
    const contabil = s('receita') - s('deducoes') - s('custos') - s('despesas'), ajustado = contabil + s('adicoes') - s('exclusoes');
    const comp30 = (saldo) => (ajustado > 0 ? Math.min(saldo, Math.floor(ajustado * 0.3)) : 0);
    const cIr = comp30(prejuizo), cCs = comp30(baseNegativa);
    trimestral = { trimestre: trimestre(comp), contabil, ajustado, compensadoIrpj: cIr, compensadoCsll: cCs, ...irpjCsll(Math.max(0, ajustado - cIr), Math.max(0, ajustado - cCs), retencoes),
      prejuizoFinal: prejuizo - cIr + Math.max(0, -ajustado), baseNegativaFinal: baseNegativa - cCs + Math.max(0, -ajustado) };
    if (ajustado < 0) avisos.push('Prejuízo fiscal no trimestre: controle o saldo na parte B do e-Lalur/e-Lacs.');
  }
  avisos.push('Lucro Real depende da escrituração contábil completa. Toda apuração passa pela conferência do contador.');
  const tributos = { ...(mensal.CBS !== undefined ? { CBS: mensal.CBS, IBS: mensal.IBS } : { PIS: mensal.PIS, COFINS: mensal.COFINS }), ISS: aplicar(receitaServicos, issAliquota), IRPJ: trimestral?.irpjTotal || 0, CSLL: trimestral?.csll || 0 };
  return { regime: 'REAL', comp, receita: m.receita, mensal, trimestral, tributos, total: soma(Object.values(tributos)), avisos };
}
