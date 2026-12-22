// Competências "AAAA-MM", datas "AAAA-MM-DD" e dias úteis bancários, no fuso de Brasília.
let relogio = null;
/** Fixa a data (testes e demonstração). null volta ao relógio real. */
export const fixarRelogio = (iso) => { relogio = iso; };
export const agoraISO = () => (relogio ? new Date(relogio + 'T12:00:00Z').toISOString() : new Date().toISOString());
export const hoje = () => relogio || new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());

export const ehComp = (c) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(String(c));
export function exigirComp(c) { if (!ehComp(c)) throw Object.assign(new Error('Competência inválida (use AAAA-MM)'), { status: 400 }); return c; }
export function somarMeses(c, n) {
  const t = Number(c.slice(0, 4)) * 12 + Number(c.slice(5, 7)) - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
export const compAnterior = (data = hoje()) => somarMeses(data.slice(0, 7), -1);
export function intervalo(de, ate) { const r = []; for (let c = de; c <= ate; c = somarMeses(c, 1)) r.push(c); return r; }
export const trimestre = (c) => Math.ceil(Number(c.slice(5, 7)) / 3);
export const fimDeTrimestre = (c) => Number(c.slice(5, 7)) % 3 === 0;
export const mesesDoTrimestre = (c) => [-2, -1, 0].map((n) => somarMeses(c, n));

const iso = (d) => d.toISOString().slice(0, 10);
const data = (s) => new Date(s + 'T00:00:00Z');
export function somarDias(s, n) { const d = data(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); }
export const diasEntre = (a, b) => Math.round((data(b) - data(a)) / 864e5);
export const ultimoDia = (c) => somarDias(somarMeses(c, 1) + '-01', -1);

function pascoa(a) {
  const g = a % 19, c = Math.floor(a / 100), e = a % 100, h = (19 * g + c - Math.floor(c / 4) - Math.floor((c - Math.floor((c + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (c % 4) + 2 * Math.floor(e / 4) - h - (e % 4)) % 7, m = Math.floor((g + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return `${a}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}
const cache = new Map();
export function feriados(ano) {
  if (!cache.has(ano)) {
    const p = pascoa(ano);
    cache.set(ano, new Set([...['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].map((d) => `${ano}-${d}`),
      somarDias(p, -48), somarDias(p, -47), somarDias(p, -2), somarDias(p, 60)])); // carnaval, sexta santa, corpus christi
  }
  return cache.get(ano);
}
export function ehUtil(s) { const w = data(s).getUTCDay(); return w !== 0 && w !== 6 && !feriados(Number(s.slice(0, 4))).has(s); }
export function proximoUtil(s) { while (!ehUtil(s)) s = somarDias(s, 1); return s; }
export function utilAnterior(s) { while (!ehUtil(s)) s = somarDias(s, -1); return s; }
export const ultimoUtil = (c) => utilAnterior(ultimoDia(c));
export const br = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
export const compBR = (c) => (c ? c.split('-').reverse().join('/') : '');
