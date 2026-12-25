// Cliente SMTP pequeno: TLS direto (465) ou STARTTLS (587, obrigatório), AUTH PLAIN, anexos em base64.
import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';

const limpo = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
const cab = (s) => (/^[\x20-\x7e]*$/.test(limpo(s)) ? limpo(s) : limpo(s).match(/.{1,30}/gsu).map((p) => `=?UTF-8?B?${Buffer.from(p).toString('base64')}?=`).join('\r\n '));
const b64 = (b) => Buffer.from(b).toString('base64').replace(/.{76}/g, '$&\r\n');
export const emailValido = (e) => /^[^\s@<>,;:"()\r\n]+@[^\s@<>,;:"()\r\n]+\.[^\s@<>,;:"()\r\n]{2,}$/.test(String(e || '')) && String(e).length <= 254;

export function montarMensagem({ de, nomeDe, para, responder, assunto, texto, html, anexos = [], id = `<${randomUUID()}@${de.split('@')[1]}>` }) {
  const m = 'm' + randomUUID(), a = 'a' + randomUUID();
  const p = [`From: ${cab(nomeDe)} <${de}>`, `To: <${para}>`, ...(responder ? [`Reply-To: <${responder}>`] : []), `Subject: ${cab(assunto)}`, `Message-ID: ${id}`, `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${m}"`, '',
    `--${m}`, `Content-Type: multipart/alternative; boundary="${a}"`, '',
    `--${a}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(texto),
    `--${a}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(html), `--${a}--`];
  for (const x of anexos) p.push(`--${m}`, `Content-Type: ${x.mime}; name="${limpo(x.nome).replace(/[^\w.-]/g, '_')}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${limpo(x.nome).replace(/[^\w.-]/g, '_')}"`, '', b64(x.conteudo));
  p.push(`--${m}--`, '');
  return p.join('\r\n');
}
export function criarSmtp({ host, porta = 587, usuario, senha, de, nomeDe, responder, ca, direto = Number(porta) === 465 }) {
  return async function enviar(msg) {
    if (!emailValido(msg.para)) throw new Error('E-mail do destinatário inválido');
    const opt = { host, port: Number(porta), servername: net.isIP(host) ? undefined : host, ...(ca ? { ca } : {}) };
    let s = direto ? tls.connect(opt) : net.connect(opt), buf = '', espera = null;
    const ligar = () => {
      s.setTimeout(30_000, () => s.destroy(new Error('SMTP: tempo esgotado')));
      s.on('data', (d) => { buf += d; const m = /^(\d{3}) .*\r\n/m.exec(buf); if (m && espera) { const e = espera, t = buf; buf = ''; espera = null; e.ok([Number(m[1]), t]); } });
      const cair = (e) => { espera?.erro(e instanceof Error ? e : new Error('SMTP: conexão encerrada')); espera = null; };
      s.on('error', cair); s.on('close', cair);
    };
    ligar();
    const resp = () => new Promise((ok, erro) => { espera = { ok, erro }; });
    const cmd = async (linha, codigo) => { const r = resp(); if (linha != null) s.write(linha + '\r\n'); const [c, t] = await r; if (c !== codigo) throw new Error(`SMTP recusou (${c}): ${t.trim().slice(0, 200)}`); return t; };
    try {
      await cmd(null, 220); await cmd('EHLO contador-pessoal', 250);
      if (!direto) {
        await cmd('STARTTLS', 220); s.removeAllListeners();
        s = tls.connect({ ...opt, socket: s }); await new Promise((ok, erro) => { s.once('secureConnect', ok); s.once('error', erro); }); ligar();
        await cmd('EHLO contador-pessoal', 250);
      }
      if (usuario) await cmd('AUTH PLAIN ' + Buffer.from(`\0${usuario}\0${senha}`).toString('base64'), 235);
      await cmd(`MAIL FROM:<${de}>`, 250); await cmd(`RCPT TO:<${msg.para}>`, 250); await cmd('DATA', 354);
      await cmd(montarMensagem({ de, nomeDe, responder, ...msg }).replace(/^\./gm, '..') + '\r\n.', 250);
      s.write('QUIT\r\n');
    } finally { s.end(); setTimeout(() => s.destroy(), 1000).unref(); }
  };
}
