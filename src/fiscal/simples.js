// Apuração do DAS do Simples Nacional: LC 123/2006, art. 18, e Resolução CGSN 140/2018.
// Aritmética exata em BigInt; cada tributo é arredondado em centavos, como no PGDAS-D.
import { tabela, LIMITE, SUBLIMITE } from './tabelas-simples.js';
import { somarMeses, intervalo } from '../nucleo/datas.js';
import { soma, pct } from '../nucleo/dinheiro.js';

export class ErroApuracao extends Error { constructor(codigo, msg, extra = {}) { super(msg); this.codigo = codigo; Object.assign(this, extra); } }

export const ANEXOS = ['I', 'II', 'III', 'IV', 'V', 'FATOR_R'];
/** Tratamentos que retiram tributos do DAS, ou trocam ISS por ICMS (transporte e comunicação). */
export const TRATAMENTOS = {
  ICMS_ST: { nome: 'ICMS por substituição tributária', retira: ['ICMS'], anexos: ['I', 'II'] },
  MONOFASICO: { nome: 'PIS/Cofins monofásico (CBS/IBS a partir de 2027)', retira: ['PIS', 'COFINS', 'CBS', 'IBS'], anexos: ['I', 'II'] },
  ISS_RETIDO: { nome: 'ISS retido pelo tomador', retira: ['ISS'], anexos: ['III', 'IV', 'V', 'FATOR_R'] },
  ISS_FIXO: { nome: 'ISS em valor fixo municipal', retira: ['ISS'], anexos: ['III', 'IV', 'V', 'FATOR_R'] },
  LOCACAO: { nome: 'Locação de bens móveis (sem ISS)', retira: ['ISS'], anexos: ['III'] },
  TRANSPORTE: { nome: 'Transporte intermunicipal ou comunicação (ICMS no lugar do ISS)', retira: [], anexos: ['III'] },
};

/** Meses da RBT12: até 2026, os 12 anteriores; desde 2027, os 12 antecedentes ao mês anterior. */
export function janela(comp, inicio) {
  const fim = somarMeses(comp, -tabela(comp).janela), ini = somarMeses(fim, -11), m = inicio.slice(0, 7);
  return intervalo(m > ini ? m : ini, fim);
}
export function mesesNecessarios(comp, inicio) {
  const m = inicio.slice(0, 7), jan = comp.slice(0, 4) + '-01';
  return [...new Set([...janela(comp, inicio), ...intervalo(m > jan ? m : jan, somarMeses(comp, -1))])].sort();
}

const faixaDe = (faixas, r) => { const i = faixas.findIndex((f) => r <= BigInt(f.ate)); return i < 0 ? faixas.length - 1 : i; };
// Fração n/d da alíquota efetiva. r (RBT12) em centavos.
function efetiva(f, r) { const b = r || 1n; return { n: b * pct(f.aliquota) - BigInt(f.deducao) * 1_000_000n, d: b * 1_000_000n }; }
const arred = (n, d) => Number((2n * n + d) / (2n * d));

/** Alíquota (fração) de cada tributo para o anexo e a RBT12, com o teto de 5% do ISS na 5ª faixa. */
function aliquotas(tab, anexo, rbt12) {
  const i = faixaDe(tab.anexos[anexo], rbt12), f = tab.anexos[anexo][i], e = efetiva(f, rbt12);
  const al = {}, D = e.d * 1_000_000n;
  for (const t of tab.tributos) al[t] = e.n * pct(f.partilha[t]);
  const red = tab.tetoIss[anexo], teto = (D * 5n) / 100n;
  let tetoIss = false;
  if (red && i === 4 && al.ISS > teto) {
    const exced = e.n * 1_000_000n - teto;
    for (const t of tab.tributos) al[t] = t === 'ISS' ? teto : (exced * pct(red[t] || 0)) / 1_000_000n;
    tetoIss = true;
  }
  return { al, D, faixa: i + 1, nominal: f.aliquota, deducao: f.deducao, efetiva: Number((e.n * 10_000_000n) / e.d) / 100000, tetoIss };
}

/**
 * @param {object} e
 * @param {string} e.comp           período de apuração
 * @param {string} e.inicio         início de atividade AAAA-MM-DD
 * @param {Record<string,{interno:number,externo:number,folha:number|null}>} e.historico meses anteriores, em centavos
 * @param {{valor:number,anexo:string,mercado?:string,tratamentos?:string[]}[]} e.receitas
 * @param {number|null} [e.folhaDoMes]
 * @param {boolean} [e.ibsCbsFora]  opção pelo regime regular de IBS e CBS (desde 2027)
 */
export function apurarSimples({ comp, inicio, historico, receitas, folhaDoMes = null, ibsCbsFora = false }) {
  const tab = tabela(comp);
  if (inicio.slice(0, 7) > comp) throw new ErroApuracao('INICIO_POSTERIOR', 'A empresa ainda não tinha iniciado atividade nesta competência');
  const faltam = mesesNecessarios(comp, inicio).filter((m) => !historico[m]);
  if (faltam.length) throw new ErroApuracao('HISTORICO_INCOMPLETO', `Faltam o faturamento de: ${faltam.join(', ')}`, { faltam });

  const avisos = [];
  const doMes = { interno: 0, externo: 0 };
  for (const r of receitas) {
    if (!ANEXOS.includes(r.anexo)) throw new ErroApuracao('SEM_ANEXO', 'Há receita sem anexo do Simples definido');
    if (!Number.isSafeInteger(r.valor) || r.valor < 0) throw new ErroApuracao('VALOR', 'Receita com valor inválido');
    doMes[r.mercado === 'externo' ? 'externo' : 'interno'] += r.valor;
  }

  const j = janela(comp, inicio), H = (m) => historico[m];
  const rbtDe = (k) => {
    const s = soma(j.map((m) => H(m)[k]));
    if (j.length === 12) return BigInt(s);
    if (j.length) return (BigInt(s) * 24n + BigInt(j.length)) / (2n * BigInt(j.length));
    return tab.janela === 2 ? 0n : BigInt(doMes[k]) * 12n; // 2027+: 1ª faixa nos dois primeiros meses
  };
  const rbt12 = { interno: rbtDe('interno'), externo: rbtDe('externo') };

  // Limites: por mercado, proporcionais no ano de início (LC 123, art. 3º, § 2º).
  const ano = comp.slice(0, 4), noAnoDeInicio = inicio.slice(0, 4) === ano;
  const prop = noAnoDeInicio ? 13 - Number(inicio.slice(5, 7)) : 12;
  const lim = Math.floor((LIMITE * prop) / 12), sub = Math.floor((SUBLIMITE * prop) / 12);
  const anoAnterior = intervalo(`${ano - 1}-01`, `${ano - 1}-12`).filter((m) => m >= inicio.slice(0, 7));
  const doAno = intervalo(ano + '-01', comp).slice(0, -1).filter((m) => m >= inicio.slice(0, 7));
  const locaisFora = {};
  for (const k of ['interno', 'externo']) {
    const antes = soma(doAno.map((m) => H(m)?.[k] || 0)), com = antes + doMes[k];
    const temAnterior = anoAnterior.every((m) => H(m)), rbaa = temAnterior ? soma(anoAnterior.map((m) => H(m)[k])) : null;
    if ((rbaa ?? 0) > LIMITE || antes > lim * 1.2) throw new ErroApuracao('EXCLUIDA', 'O limite do Simples Nacional foi ultrapassado: a empresa deve ser tributada pelo Lucro Presumido ou Real');
    locaisFora[k] = (rbaa ?? 0) > SUBLIMITE || antes > sub * 1.2;
    if (com > sub && !locaisFora[k]) throw new ErroApuracao('SUBLIMITE', 'A receita do ano ultrapassa o sublimite de R$ 3,6 milhões: a segregação da parcela excedente exige conferência técnica');
    if (com > lim) throw new ErroApuracao('LIMITE', 'A receita do ano ultrapassa o limite do Simples Nacional');
    if (com > sub * 0.8 && !locaisFora[k]) avisos.push('Receita do ano acima de 80% do sublimite de R$ 3,6 milhões. Planeje a mudança de regime.');
    if (rbaa === null && anoAnterior.length) avisos.push('O faturamento completo do ano anterior não foi informado; a verificação dos limites ficou parcial.');
  }

  // Fator R: folha de 12 meses (salários, pró-labore, CPP e FGTS) sobre a receita, truncado em duas casas.
  let fatorR = null;
  if (receitas.some((r) => r.anexo === 'FATOR_R')) {
    let folha, receita;
    if (!j.length && tab.janela === 2) fatorR = { valor: 0.28, folha: null, receita: null, anexo: 'III' };
    else {
      if (j.length) {
        const sem = j.filter((m) => H(m).folha == null);
        if (sem.length) throw new ErroApuracao('FOLHA_INCOMPLETA', `Informe a folha de pagamento de: ${sem.join(', ')}`, { faltam: sem });
        folha = soma(j.map((m) => H(m).folha)); receita = soma(j.map((m) => H(m).interno + H(m).externo));
      } else {
        if (folhaDoMes == null) throw new ErroApuracao('FOLHA_INCOMPLETA', 'Informe a folha de pagamento do mês', { faltam: [comp] });
        folha = folhaDoMes; receita = doMes.interno + doMes.externo;
      }
      const valor = receita === 0 ? (folha ? 0.28 : 0.01) : folha === 0 ? 0.01 : Number((BigInt(folha) * 100n) / BigInt(receita)) / 100;
      fatorR = { valor, folha, receita, anexo: valor >= 0.28 ? 'III' : 'V' };
    }
  }

  const tributos = Object.fromEntries(tab.tributos.map((t) => [t, 0]));
  const linhas = receitas.map((r) => {
    const k = r.mercado === 'externo' ? 'externo' : 'interno', anexo = r.anexo === 'FATOR_R' ? fatorR.anexo : r.anexo, trat = r.tratamentos || [];
    for (const t of trat) if (!TRATAMENTOS[t]?.anexos.includes(r.anexo)) throw new ErroApuracao('TRATAMENTO', `Tratamento ${t} não se aplica ao Anexo ${r.anexo}`);
    const a = aliquotas(tab, anexo, rbt12[k]);
    if (trat.includes('TRANSPORTE')) { // Anexo III sem ISS, com o ICMS do Anexo I (art. 18, § 5º-E)
      const i = aliquotas(tab, 'I', rbt12[k]);
      a.al.ISS = 0n; a.al.ICMS = (i.al.ICMS * a.D) / i.D;
    }
    const fora = new Set([...trat.flatMap((t) => TRATAMENTOS[t].retira), ...(k === 'externo' ? tab.semNaExportacao : []), ...(locaisFora[k] ? tab.locais : []), ...(ibsCbsFora && tab.janela === 2 ? ['CBS', 'IBS'] : [])]);
    const valores = {};
    for (const t of tab.tributos) { valores[t] = fora.has(t) ? 0 : arred(BigInt(r.valor) * a.al[t], a.D); tributos[t] += valores[t]; }
    return { descricao: r.descricao, anexo, mercado: k, valor: r.valor, tratamentos: trat, faixa: a.faixa, nominal: a.nominal, deducao: a.deducao, efetiva: a.efetiva, tetoIss: a.tetoIss, valores, total: soma(Object.values(valores)) };
  });
  if (locaisFora.interno) avisos.push('Sublimite ultrapassado: ICMS e ISS são recolhidos fora do DAS, pelo regime normal.');
  if (receitas.some((r) => r.anexo === 'IV' && r.valor)) avisos.push('Anexo IV: o INSS patronal (CPP) não está no DAS e é recolhido pela DCTFWeb.');
  if (ibsCbsFora && tab.janela === 2) avisos.push('IBS e CBS pelo regime regular: apurados e pagos fora do DAS.');
  return { regime: 'SIMPLES', comp, rbt12: { interno: Number(rbt12.interno), externo: Number(rbt12.externo) }, janela: j, fatorR, receita: doMes.interno + doMes.externo, linhas, tributos, total: soma(Object.values(tributos)), avisos };
}
