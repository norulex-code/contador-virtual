// Dinheiro sempre em centavos inteiros. Frações exatas em BigInt; nada de ponto flutuante no cálculo.
export function centavos(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('Valor inválido');
    return Math.round((v + Math.sign(v) * 1e-9) * 100);
  }
  let s = String(v ?? '').replace(/[R$\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`Valor inválido: "${v}"`);
  const neg = s.startsWith('-');
  const [i, d = ''] = s.replace('-', '').split('.');
  const c = Number(i) * 100 + Number((d + '00').slice(0, 2)) + (Number(d[2] || 0) >= 5 ? 1 : 0);
  if (!Number.isSafeInteger(c)) throw new Error('Valor fora do intervalo');
  return neg ? -c : c;
}
export const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ');
export const decimal = (c) => Math.round(c) / 100; // para JSON das APIs

/** Percentual em texto ou número ("15.33") para inteiro na base 1e6 (15.33% = 153300). */
export const pct = (p) => BigInt(Math.round(Number(p) * 10000));
export const BASE = 1_000_000n;

/** a × b / c, meio para cima, com a, b, c inteiros não negativos. */
export function mulDiv(a, b, c) {
  a = BigInt(a); b = BigInt(b); c = BigInt(c);
  return Number((a * b * 2n + c) / (2n * c));
}
/** Aplica percentual (ex.: 4.8) sobre centavos. Aceita base negativa só para zerar. */
export const aplicar = (cent, p) => (cent <= 0 ? 0 : mulDiv(cent, pct(p), BASE));
export const soma = (l) => l.reduce((a, b) => a + b, 0);
