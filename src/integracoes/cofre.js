// AES-256-GCM. A chave mestra fica só na variável CHAVE_MESTRA; o contexto (AAD) prende o conteúdo ao cliente.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
export function criarCofre(chaveB64) {
  const k = Buffer.from(String(chaveB64 || ''), 'base64');
  if (k.length !== 32) throw new Error('CHAVE_MESTRA deve ter 32 bytes em base64 (gere com: openssl rand -base64 32)');
  return {
    fechar(texto, contexto) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', k, iv).setAAD(Buffer.from(contexto)); const d = Buffer.concat([c.update(texto, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), d]).toString('base64'); },
    abrir(b64, contexto) { const b = Buffer.from(b64, 'base64'), d = createDecipheriv('aes-256-gcm', k, b.subarray(0, 12)).setAAD(Buffer.from(contexto)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); },
  };
}
