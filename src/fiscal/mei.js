import { parametros } from './parametros.js';
import { aplicar } from '../nucleo/dinheiro.js';
/** DAS do MEI (SIMEI): 5% do salário mínimo (12% transportador autônomo) + ICMS R$ 1 e/ou ISS R$ 5; desde 2027, R$ 1 de CBS e IBS. */
export function apurarMei({ comp, atividade = 'SERVICO', caminhoneiro = false }) {
  const p = parametros(comp), t = { INSS: aplicar(p.salarioMinimo, caminhoneiro ? 12 : 5), ICMS: atividade === 'SERVICO' ? 0 : 100, ISS: atividade === 'COMERCIO' ? 0 : 500 };
  if (comp >= '2027-01') t['CBS/IBS'] = 100;
  return { regime: 'MEI', comp, tributos: t, total: Object.values(t).reduce((a, b) => a + b, 0), avisos: p.previsto ? [`Valor previsto: ${p.fonte}. A guia oficial prevalece.`] : [] };
}
export const LIMITE_MEI = 81_000_00;
/** Limite anual de receita, proporcional aos meses no ano de abertura (LC 123/2006, art. 18-A e 18-F). */
export function limiteMei({ inicio, ano, caminhoneiro = false }) {
  const cheio = caminhoneiro ? 251_600_00 : LIMITE_MEI, meses = inicio?.slice(0, 4) === String(ano) ? 13 - Number(inicio.slice(5, 7)) : 12;
  return Math.round((cheio / 12) * meses);
}
