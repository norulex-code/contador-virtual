import { parametros } from './parametros.js';
import { aplicar } from '../nucleo/dinheiro.js';
/** DAS do MEI (SIMEI): 5% do salário mínimo (12% transportador autônomo) + ICMS R$ 1 e/ou ISS R$ 5; desde 2027, R$ 1 de CBS e IBS. */
export function apurarMei({ comp, atividade = 'SERVICO', caminhoneiro = false }) {
  const p = parametros(comp), t = { INSS: aplicar(p.salarioMinimo, caminhoneiro ? 12 : 5), ICMS: atividade === 'SERVICO' ? 0 : 100, ISS: atividade === 'COMERCIO' ? 0 : 500 };
  if (comp >= '2027-01') t['CBS/IBS'] = 100;
  return { regime: 'MEI', comp, tributos: t, total: Object.values(t).reduce((a, b) => a + b, 0), avisos: p.previsto ? [`Valor previsto: ${p.fonte}. A guia oficial prevalece.`] : [] };
}
export const LIMITE_MEI = 81_000_00;
