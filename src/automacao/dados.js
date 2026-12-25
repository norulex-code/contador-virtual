// Lê o que a empresa tem no banco e monta a entrada dos motores fiscais.
import { soma } from '../nucleo/dinheiro.js';
import { intervalo, somarMeses, mesesDoTrimestre, fimDeTrimestre, hoje } from '../nucleo/datas.js';
import { apurarSimples, mesesNecessarios, janela, ErroApuracao } from '../fiscal/simples.js';
import { apurarMei } from '../fiscal/mei.js';
import { apurarPresumido } from '../fiscal/presumido.js';
import { apurarReal } from '../fiscal/real.js';
import { calcularFolha } from '../fiscal/folha.js';

export function criarDados(db) {
  const cliente = (id) => { const c = db.um('SELECT * FROM clientes WHERE id = ?', id); return c && { ...c, config: JSON.parse(c.config), cnaes: JSON.parse(c.cnaes || '[]') }; };
  const mes = (id, comp) => db.um('SELECT * FROM competencias WHERE cliente_id = ? AND comp = ?', id, comp);

  function documentos(c, comp) {
    const grupos = new Map();
    for (const d of db.todos('SELECT * FROM documentos WHERE cliente_id = ? AND comp = ? AND cancelado = 0', c.id, comp)) {
      const padrao = d.anexo ? null : c.config, anexo = d.anexo || padrao.anexo || null, t = JSON.parse(d.tratamentos);
      const trat = [...new Set([...t, ...(padrao?.tratamentos || [])])].sort();
      if (trat.includes('ICMS_ST') && !['I', 'II'].includes(anexo)) trat.splice(trat.indexOf('ICMS_ST'), 1);
      const k = [anexo, d.mercado, trat].join('|'), g = grupos.get(k) || { anexo, mercado: d.mercado, tratamentos: trat, valor: 0, qtd: 0, descricao: 'Receita do Anexo ' + (anexo === 'FATOR_R' ? 'III ou V (Fator R)' : anexo) + (d.mercado === 'externo' ? ' — exportação' : '') };
      g.valor += d.valor; g.qtd++; grupos.set(k, g);
    }
    return [...grupos.values()];
  }
  function pessoas(c, comp) { return db.todos('SELECT * FROM pessoas WHERE cliente_id = ? AND desde <= ? AND (ate IS NULL OR ate >= ?)', c.id, comp, comp); }
  const patronalFora = (c) => c.regime === 'PRESUMIDO' || c.regime === 'REAL' || (c.regime === 'SIMPLES' && c.config.anexo === 'IV');
  const folha = (c, comp) => { const p = pessoas(c, comp); return p.length ? calcularFolha({ comp, pessoas: p, patronalFora: patronalFora(c), rat: c.config.rat ?? 2, terceiros: c.regime === 'SIMPLES' ? 0 : c.config.terceiros ?? 5.8 }) : null; };

  /** Receita e folha de um mês, ou null se ainda não foi informado e confirmado. */
  function fechado(c, comp) {
    const m = mes(c.id, comp);
    if (!m) return null;
    let interno = m.interno, externo = m.externo ?? 0;
    if (interno == null) {
      if (!m.confirmada) return null;
      const g = documentos(c, comp); interno = soma(g.filter((x) => x.mercado !== 'externo').map((x) => x.valor)); externo = soma(g.filter((x) => x.mercado === 'externo').map((x) => x.valor));
    }
    const f = m.folha ?? (comp >= c.desde ? folha(c, comp)?.fatorR : null) ?? (c.config.semFolha ? 0 : null);
    return { interno, externo, folha: f };
  }
  function historico(c, comp) {
    const h = {};
    for (const m of intervalo(somarMeses(comp, -25), somarMeses(comp, -1))) { const x = fechado(c, m); if (x) h[m] = x; }
    return h;
  }
  function lancamentos(c, comp) { return Object.fromEntries(db.todos('SELECT tipo, SUM(valor) v FROM lancamentos WHERE cliente_id = ? AND comp = ? GROUP BY tipo', c.id, comp).map((l) => [l.tipo, l.v])); }
  const servico = (g) => !['I', 'II'].includes(g.anexo);
  function exigirMeses(c, comps) { const f = comps.filter((m) => m >= c.inicio_atividade.slice(0, 7) && !fechado(c, m)); if (f.length) throw new ErroApuracao('HISTORICO_INCOMPLETO', `Falta confirmar o faturamento de: ${f.join(', ')}`, { faltam: f }); }

  function calcular(c, comp) {
    const g = documentos(c, comp);
    if (c.regime === 'MEI') return apurarMei({ comp, atividade: c.config.mei, caminhoneiro: c.config.caminhoneiro });
    if (c.regime === 'SIMPLES') return apurarSimples({ comp, inicio: c.inicio_atividade, historico: historico(c, comp), receitas: g.length ? g : [{ anexo: c.config.anexo, valor: 0, mercado: 'interno', tratamentos: [], descricao: 'Sem movimento' }], folhaDoMes: fechado(c, comp)?.folha ?? null, ibsCbsFora: !!c.config.ibsCbsFora });
    const tri = fimDeTrimestre(comp) ? mesesDoTrimestre(comp) : [comp];
    exigirMeses(c, tri);
    const total = (x) => soma(x.map((y) => y.valor)), iss = { issAliquota: c.config.issAliquota || 0, receitaServicos: total(g.filter((x) => servico(x) && x.mercado !== 'externo' && !x.tratamentos.includes('ISS_RETIDO'))) };
    const meses = {}; const ret = { irpj: 0, csll: 0 };
    for (const m of tri) {
      const d = documentos(c, m), l = lancamentos(c, m), f = fechado(c, m), receita = f ? f.interno + f.externo : 0;
      ret.irpj += l.RETENCAO_IRPJ || 0; ret.csll += l.RETENCAO_CSLL || 0;
      if (c.regime === 'REAL') { meses[m] = { receita, exportacao: f?.externo || 0, deducoes: l.DEDUCAO || 0, custos: l.CUSTO || 0, despesas: l.DESPESA || 0, adicoes: l.ADICAO || 0, exclusoes: l.EXCLUSAO || 0, creditos: l.CREDITO || 0 }; meses[m].receita += l.OUTRAS_RECEITAS || 0; continue; }
      const rec = {}, pad = c.config.presuncao || 'SERVICOS';
      if (d.length) for (const x of d) { const k = servico(x) ? (pad === 'COMERCIO' && !x.tratamentos.includes('TRANSPORTE') ? 'SERVICOS' : pad) : pad === 'COMBUSTIVEL' ? pad : 'COMERCIO'; rec[k] = (rec[k] || 0) + x.valor; } else rec[pad] = receita;
      meses[m] = { receitas: rec, exportacao: f?.externo || 0, outras: l.OUTRAS_RECEITAS || 0 };
    }
    if (c.regime === 'REAL') return apurarReal({ comp, meses, prejuizo: c.config.prejuizo || 0, baseNegativa: c.config.baseNegativa || 0, retencoes: ret, ...iss });
    // Sobra do limite trimestral de R$ 1,25 milhão (LC 224/2025) nos trimestres anteriores do ano.
    let sobraLimite = 0;
    if (fimDeTrimestre(comp)) for (let q = 3; q < Number(comp.slice(5)); q += 3) {
      const ms = mesesDoTrimestre(`${comp.slice(0, 4)}-${String(q).padStart(2, '0')}`).filter((m) => m >= c.inicio_atividade.slice(0, 7)), fs = ms.map((m) => fechado(c, m));
      if (fs.every(Boolean)) sobraLimite = Math.max(0, sobraLimite + 1_250_000_00 - soma(fs.map((x) => x.interno + x.externo)));
    }
    return apurarPresumido({ comp, meses, retencoes: ret, sobraLimite, ...iss });
  }
  const folhas12 = (c, comp) => janela(comp, c.inicio_atividade).map((m) => ({ comp: m, valor: fechado(c, m)?.folha ?? 0 }));
  /** Meses anteriores que ainda precisam ser informados para apurar `comp`. */
  function mesesFaltando(c, comp) { return c.regime === 'SIMPLES' && c.inicio_atividade ? mesesNecessarios(comp, c.inicio_atividade).filter((m) => { const f = fechado(c, m); return !f || (c.config.anexo === 'FATOR_R' && f.folha == null); }) : []; }
  return { cliente, mes, documentos, folha, fechado, historico, calcular, folhas12, mesesFaltando, temFolha: (c, m = hoje().slice(0, 7)) => pessoas(c, m).length > 0, temEmpregado: (c, m = hoje().slice(0, 7)) => pessoas(c, m).some((p) => p.tipo === 'EMPREGADO') };
}
