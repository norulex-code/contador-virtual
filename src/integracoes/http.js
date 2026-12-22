// POST/GET HTTPS com ou sem certificado de cliente (mTLS). Os servidores são sempre fixos no código.
import https from 'node:https';
export class ErroRede extends Error { constructor(m, enviado) { super(m); this.rede = true; this.enviado = enviado; } }
export function pedir(url, { metodo = 'GET', cabecalhos = {}, corpo, key, cert, limite = 60_000 } = {}) {
  return new Promise((ok, erro) => {
    let enviado = false;
    const r = https.request(url, { method: metodo, key, cert, timeout: limite, headers: { accept: 'application/json', ...cabecalhos, ...(corpo != null ? { 'content-length': Buffer.byteLength(corpo) } : {}) } }, (res) => {
      const p = []; let t = 0;
      res.on('data', (c) => { t += c.length; if (t > 40e6) r.destroy(new Error('resposta grande demais')); else p.push(c); });
      res.on('end', () => ok({ status: res.statusCode, cabecalhos: res.headers, corpo: Buffer.concat(p) }));
      res.on('error', (e) => erro(new ErroRede(e.message, true)));
    });
    r.on('finish', () => { enviado = true; });
    r.on('timeout', () => r.destroy(new Error('tempo esgotado')));
    r.on('error', (e) => erro(new ErroRede(`Falha de comunicação com ${new URL(url).hostname}: ${e.message}`, enviado)));
    r.end(corpo);
  });
}
export const json = (b) => { try { return JSON.parse(b.toString('utf8')); } catch { return null; } };
