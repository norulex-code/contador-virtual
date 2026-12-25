// Resumo das notas por cliente (tomador) e por mês. Valores brutos das notas não canceladas: não é o que foi recebido.
import { normalizar } from '../nucleo/texto.js';

export function resumoTomadores(db, c, ano) {
  const notas = db.todos(`SELECT comp, chave, numero, data, tomador, tomador_doc doc, descricao, valor, tipo, 0 anterior, NULL manual FROM documentos WHERE cliente_id = ? AND cancelado = 0
    UNION ALL SELECT comp, chave, numero, data, tomador, tomador_doc, descricao, valor, 'NFSE', 1, CASE WHEN manual THEN id END FROM notas_anteriores a WHERE cliente_id = ? AND cancelado = 0
      AND NOT EXISTS (SELECT 1 FROM documentos d WHERE d.cliente_id = a.cliente_id AND d.chave IN (a.chave, a.chave || '-ST')) ORDER BY comp, data, numero`, c.id, c.id);
  const anos = [...new Set(notas.map((n) => n.comp.slice(0, 4)))].sort().reverse(); ano = anos.includes(ano) ? ano : anos[0] || null;
  // Nota sem CNPJ/CPF entra no grupo do mesmo nome, mas só se esse nome tiver um único documento.
  const docs = new Map(); for (const n of notas) if (n.doc && n.tomador) { const k = normalizar(n.tomador); docs.set(k, (docs.get(k) || new Set()).add(n.doc)); }
  const g = new Map(), meses = {}; let total = 0, qtd = 0;
  for (const n of notas) {
    if (n.comp.slice(0, 4) !== ano) continue;
    const nome = n.tomador && normalizar(n.tomador), unico = nome && docs.get(nome), doc = n.doc || (unico?.size === 1 ? [...unico][0] : null), semNota = !['NFSE', 'NFE', 'NFCE'].includes(n.tipo);
    const k = doc ? 'D' + doc : nome ? 'N' + nome : semNota ? 'informada' : 'sem';
    const x = g.get(k) || { doc, nome: n.tomador || (semNota ? 'Receita informada sem nota' : 'Consumidor não identificado'), semNota: k === 'informada', total: 0, meses: {}, notas: [] }; g.set(k, x);
    if (n.tomador) x.nome = n.tomador; x.total += n.valor; x.meses[n.comp] = (x.meses[n.comp] || 0) + n.valor; meses[n.comp] = (meses[n.comp] || 0) + n.valor; total += n.valor;
    const base = n.chave.replace(/-ST$/, ''), ja = x.notas.find((y) => y.chave === base);
    if (ja) ja.valor += n.valor; else { x.notas.push({ chave: base, numero: n.numero, data: n.data, comp: n.comp, descricao: n.descricao, valor: n.valor, anterior: !!n.anterior, manual: n.manual }); if (!semNota) qtd++; }
  }
  const tomadores = [...g.values()].map((x) => ({ ...x, notas: x.notas.reverse() })).sort((a, b) => a.semNota - b.semNota || b.total - a.total || a.nome.localeCompare(b.nome));
  return { ano, anos, desde: c.desde, meses: Object.keys(meses).sort(), porMes: meses, total, notas: qtd, tomadores };
}
