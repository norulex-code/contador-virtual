/** Nome para comparação: sem acento, pontuação nem diferença de maiúsculas. */
export const normalizar = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
