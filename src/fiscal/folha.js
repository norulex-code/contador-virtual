import { parametros } from './parametros.js';
import { aplicar, soma } from '../nucleo/dinheiro.js';

export function inssEmpregado(salario, p) {
  let ant = 0, t = 0; // soma as faixas em décimos de milésimo e arredonda uma vez só
  for (const [ate, al] of p.inss) { if (salario > ant) t += (Math.min(salario, ate) - ant) * Math.round(al * 10); ant = ate; }
  return Math.round(t / 1000);
}
export function irrf(bruto, inss, dependentes, p) {
  const base = Math.max(0, bruto - Math.max(p.simplificado, inss + dependentes * p.dependente));
  const [, al, ded] = p.irrf.find(([ate]) => base <= ate);
  let ir = Math.max(0, aplicar(base, al) - ded);
  const r = p.redutor;
  if (r && bruto <= r.isento) ir = 0;
  else if (r && bruto <= r.ate) ir = Math.max(0, ir - Math.max(0, Math.round(r.constante - r.fator * bruto)));
  return ir;
}
/**
 * Folha mensal. `patronalFora`: true quando a CPP não está no DAS (Anexo IV, Presumido, Real).
 * RAT e terceiros dependem do CNAE e do FAP: vêm da configuração do cliente.
 */
export function calcularFolha({ comp, pessoas, patronalFora = false, rat = 2, terceiros = 5.8 }) {
  const p = parametros(comp), teto = p.inss.at(-1)[0];
  const linhas = pessoas.map((x) => {
    const prolabore = x.tipo === 'PROLABORE';
    const inss = prolabore ? aplicar(Math.min(x.salario, teto), 11) : inssEmpregado(x.salario, p);
    const ir = irrf(x.salario, inss, x.dependentes || 0, p);
    return { nome: x.nome, tipo: x.tipo, bruto: x.salario, inss, irrf: ir, liquido: x.salario - inss - ir, fgts: prolabore ? 0 : aplicar(x.salario, 8) };
  });
  const s = (k, f = () => true) => soma(linhas.filter(f).map((l) => l[k]));
  const bruto = s('bruto'), empregados = s('bruto', (l) => l.tipo !== 'PROLABORE');
  const patronal = patronalFora ? aplicar(bruto, 20) + aplicar(empregados, rat) + aplicar(empregados, terceiros) : 0;
  const fgts = s('fgts');
  return { comp, linhas, bruto, inssRetido: s('inss'), irrf: s('irrf'), patronal, fgts, liquido: s('liquido'), guiaDctfweb: s('inss') + s('irrf') + patronal, fatorR: bruto + fgts + patronal,
    avisos: p.previsto ? [p.fonte] : [] };
}
