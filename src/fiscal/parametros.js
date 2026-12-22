// Parâmetros que mudam por ano. Um valor `previsto: true` ainda depende de ato oficial: a plataforma
// calcula com ele, avisa, e nunca o usa para transmitir nada.
export const ANOS = {
  2025: {
    salarioMinimo: 151800, inss: [[151800, 7.5], [279388, 9], [419083, 12], [815741, 14]],
    irrf: [[242880, 0, 0], [282665, 7.5, 18216], [375105, 15, 39416], [466468, 22.5, 67549], [Infinity, 27.5, 90873]],
    simplificado: 60720, dependente: 18959, redutor: null, fonte: 'Portaria MPS/MF 6/2025; Lei 15.191/2025',
  },
  2026: {
    salarioMinimo: 162100, inss: [[162100, 7.5], [290284, 9], [435427, 12], [847555, 14]],
    irrf: [[242880, 0, 0], [282665, 7.5, 18216], [375105, 15, 39416], [466468, 22.5, 67549], [Infinity, 27.5, 90873]],
    simplificado: 60720, dependente: 18959, redutor: { isento: 500000, ate: 735000, constante: 97862, fator: 0.133145 },
    fonte: 'Portaria MPS/MF 13/2026; Lei 15.270/2025',
  },
};
ANOS[2027] = { ...ANOS[2026], salarioMinimo: 174300, previsto: true, fonte: 'Salário mínimo de R$ 1.743,00 pela regra de reajuste, pendente de decreto; tabelas de INSS e IRRF ainda as de 2026' };

export function parametros(comp) {
  const p = ANOS[comp.slice(0, 4)];
  if (!p) throw Object.assign(new Error(`Parâmetros de ${comp.slice(0, 4)} não cadastrados em src/fiscal/parametros.js`), { codigo: 'PARAMETROS_AUSENTES' });
  return p;
}
/** CBS e IBS do regime regular. Resolução do Senado 61/2026: 10,5% de referência, menos 0,1 p.p. em 2027 (LC 214/2025). */
export function ibsCbs(comp) {
  if (comp < '2027-01') return null;
  if (comp <= '2027-12') return { cbs: 10.4, ibs: 0.1, fonte: 'Resolução do Senado 61/2026; LC 214/2025' };
  throw Object.assign(new Error(`Alíquotas de CBS e IBS para ${comp.slice(0, 4)} ainda não cadastradas`), { codigo: 'PARAMETROS_AUSENTES' });
}
