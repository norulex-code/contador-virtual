// Gerador mínimo de PDF (A4, Helvetica, WinAnsi) para memórias de cálculo e documentos de simulação.
const LARG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const base = (ch) => ch.normalize('NFD')[0].charCodeAt(0);
export const largura = (s, t) => [...s].reduce((a, ch) => a + (LARG[base(ch) - 32] ?? 556), 0) * t / 1000;
const esc = (s) => String(s).replace(/[–—]/g, '-').replace(/[“”]/g, '"').replace(/’/g, "'").replace(/[^\x20-\xff]/g, '?').replace(/([\\()])/g, '\\$1');

export function criarPdf({ titulo, marca }) {
  const paginas = []; let ops, y;
  const nova = () => { ops = []; paginas.push(ops); y = 790; if (marca) ops.push(`q 0.93 0.86 0.86 rg BT /B 54 Tf 0.707 0.707 -0.707 0.707 120 200 Tm (${esc(marca)}) Tj ET Q`); };
  nova();
  const api = {
    texto(s, { t = 10, b = false, x = 50, dir = false, cor = '0.1 0.13 0.18', max = 495, avanco = true } = {}) {
      const linhas = []; let l = '';
      for (const p of String(s).split(' ')) { if (l && largura(l + ' ' + p, t) > max) { linhas.push(l); l = p; } else l = l ? l + ' ' + p : p; }
      linhas.push(l);
      for (const q of linhas) { if (y < 60) nova(); ops.push(`${cor} rg BT /${b ? 'B' : 'R'} ${t} Tf ${(dir ? 545 - largura(q, t) * (b ? 1.06 : 1) : x).toFixed(1)} ${y} Td (${esc(q)}) Tj ET`); if (avanco) y -= t * 1.5; }
      return api;
    },
    linha(a, b, o = {}) { api.texto(a, { ...o, max: 380, avanco: false }); return api.texto(b, { ...o, dir: true }); },
    regua() { ops.push(`0.8 0.83 0.87 RG 0.7 w 50 ${y + 6} m 545 ${y + 6} l S`); y -= 8; return api; },
    espaco(n = 8) { y -= n; return api; },
    fim() {
      const o = ['', '<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', `<< /Title (${esc(titulo)}) /Producer (Contador-pessoal) >>`], ids = [];
      paginas.forEach((p) => { const s = p.join('\n'), i = o.length; ids.push(i); o.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /R 3 0 R /B 4 0 R >> >> /Contents ${i + 1} 0 R >>`, `<< /Length ${Buffer.byteLength(s, 'latin1')} >>\nstream\n${s}\nendstream`); });
      o[2] = `<< /Type /Pages /Kids [${ids.map((i) => i + ' 0 R').join(' ')}] /Count ${ids.length} >>`;
      let s = '%PDF-1.4\n'; const pos = [];
      for (let i = 1; i < o.length; i++) { pos[i] = Buffer.byteLength(s, 'latin1'); s += `${i} 0 obj\n${o[i]}\nendobj\n`; }
      const x = Buffer.byteLength(s, 'latin1');
      s += `xref\n0 ${o.length}\n0000000000 65535 f \n${pos.slice(1).map((p) => String(p).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${o.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${x}\n%%EOF`;
      return Buffer.from(s, 'latin1');
    },
  };
  return api;
}
