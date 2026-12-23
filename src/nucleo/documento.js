// CNPJ numérico e alfanumérico (IN RFB 2.229/2024): letras valem código ASCII − 48.
export const limparCnpj = (v) => String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
export function cnpjValido(v) {
  const c = limparCnpj(v);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(\d)\1{13}$/.test(c)) return false;
  const dv = (s) => {
    let peso = 2, t = 0;
    for (let i = s.length - 1; i >= 0; i--) { t += (s.charCodeAt(i) - 48) * peso; peso = peso === 9 ? 2 : peso + 1; }
    const r = t % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = dv(c.slice(0, 12));
  return c.slice(12) === `${d1}${dv(c.slice(0, 12) + d1)}`;
}
export const formatarCnpj = (c) => (c?.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c);
/** Completa os dígitos verificadores de uma raiz de 12 posições (demonstração e testes). */
export function comDigitos(raiz12) { for (let i = 0; i < 100; i++) { const c = raiz12 + String(i).padStart(2, '0'); if (cnpjValido(c)) return c; } throw new Error('raiz inválida'); }
export function cpfValido(v) {
  if (!/^\d{11}$/.test(v) || /^(\d)\1{10}$/.test(v)) return false;
  const dv = (n) => { let t = 0; for (let i = 0; i < n; i++) t += Number(v[i]) * (n + 1 - i); return ((t * 10) % 11) % 10; };
  return dv(9) === Number(v[9]) && dv(10) === Number(v[10]);
}
export const formatarDoc = (d) => (d?.length === 11 ? d.replace(/^(...)(...)(...)(..)$/, '$1.$2.$3-$4') : formatarCnpj(d));
