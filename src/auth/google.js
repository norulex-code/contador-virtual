// OpenID Connect com o Google: response_type=id_token, form_post, validação completa do ID Token no servidor.
import { createPublicKey, verify, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const JWKS = 'https://www.googleapis.com/oauth2/v3/certs', EMISSORES = ['https://accounts.google.com', 'accounts.google.com'], FOLGA = 60;
export const sha = (s) => createHash('sha256').update(s).digest('hex');
export const aleatorio = () => randomBytes(32).toString('base64url');
export const iguais = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const negar = (m) => { throw Object.assign(new Error(m), { login: true }); };
const ler = (p) => { try { return JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); } catch { return negar('token ilegível'); } };

export function criarChaves(buscar = async () => { const r = await fetch(JWKS, { signal: AbortSignal.timeout(10_000) }); if (!r.ok) throw new Error('JWKS HTTP ' + r.status); return { jwks: await r.json(), maxAge: Number(/max-age=(\d+)/.exec(r.headers.get('cache-control') || '')?.[1]) || 3600 }; }) {
  let chaves = new Map(), ate = 0, ultima = 0;
  return async function chave(kid) {
    const agora = Date.now();
    // kid desconhecido busca de novo, no máximo uma vez por minuto
    if (agora >= ate || (!chaves.has(kid) && agora - ultima > 60_000)) {
      ultima = agora; const { jwks, maxAge = 3600 } = await buscar();
      chaves = new Map((jwks.keys || []).filter((k) => k.kty === 'RSA' && k.kid && (!k.use || k.use === 'sig') && (!k.alg || k.alg === 'RS256')).map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })])); ate = agora + maxAge * 1000;
    }
    return chaves.get(kid) || negar('chave de assinatura desconhecida');
  };
}
export async function validarIdToken(token, { clientId, nonce, chave, agora = Date.now() }) {
  const p = String(token || '').split('.');
  if (p.length !== 3 || token.length > 10_000) negar('token malformado');
  const h = ler(p[0]);
  if (h.alg !== 'RS256' || typeof h.kid !== 'string') negar('algoritmo não aceito');
  if (!verify('RSA-SHA256', Buffer.from(`${p[0]}.${p[1]}`), await chave(h.kid), Buffer.from(p[2], 'base64url'))) negar('assinatura inválida');
  const c = ler(p[1]), s = Math.floor(agora / 1000);
  if (!EMISSORES.includes(c.iss)) negar('emissor inválido');
  if (c.aud !== clientId || (c.azp !== undefined && c.azp !== clientId)) negar('público inválido');
  if (!Number.isFinite(c.exp) || c.exp + FOLGA < s) negar('token expirado');
  if (!Number.isFinite(c.iat) || c.iat - FOLGA > s) negar('token emitido no futuro');
  if (!nonce || typeof c.nonce !== 'string' || !iguais(c.nonce, nonce)) negar('nonce inválido');
  if (typeof c.sub !== 'string' || !c.sub || c.sub.length > 255) negar('token sem identificação');
  return { sub: c.sub, email: typeof c.email === 'string' ? c.email.trim().toLowerCase() : null, emailVerificado: c.email_verified === true, nome: typeof c.name === 'string' ? c.name.slice(0, 120) : null };
}
/** Caminho relativo seguro para voltar depois do login. */
export function voltaSegura(v) { return typeof v === 'string' && v.length <= 300 && /^\/(?![/\\])[^\\\x00-\x1f\x7f%]*$/.test(v) ? v : '/'; }
