import http from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ErroHttp } from './nucleo/erro.js';
import { abrirBanco } from './banco.js';
import { criarCofre } from './integracoes/cofre.js';
import { criarMotor } from './automacao/motor.js';
import { criarApi } from './api.js';
import { criarContas } from './auth/contas.js';
import { criarChaves, validarIdToken, voltaSegura, iguais, sha } from './auth/google.js';
import { Serpro } from './integracoes/serpro.js';
import { Receita } from './integracoes/receita.js';
import { receitaSimulada } from './integracoes/fabrica-simulada.js';
import { criarSmtp } from './integracoes/smtp.js';
import { baixarNfse } from './integracoes/adn.js';
import { Sefin } from './integracoes/nfse.js';
import { consultarCnpj } from './integracoes/cadastro.js';
import { carregarConfig } from './config.js';

const RETORNO = '/api/auth/google/retorno', SESSAO = '__Host-cv_sessao', ESTADO = '__Host-cv_estado';
const ESTATICOS = { '/estilo.css': 'text/css', '/app.js': 'text/javascript', '/icone.svg': 'image/svg+xml' };
const arq = (n) => readFileSync(new URL('../publico' + n, import.meta.url));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self' https://accounts.google.com; base-uri 'none'; frame-ancestors 'none'";
const cookies = (h) => Object.fromEntries(String(h || '').split(/;\s*/).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));

export function montar(cfg, { consultar = consultarCnpj, chaves = criarChaves(), db = null } = {}) {
  if (!db) { mkdirSync(dirname(cfg.banco), { recursive: true, mode: 0o700 }); db = abrirBanco(cfg.banco); }
  const antes = db.config('ambiente'); // declarações simuladas não podem ser tomadas por reais
  if (antes && antes !== cfg.ambiente) throw Object.assign(new Error(`Este banco foi criado no ambiente "${antes}". Use outro arquivo em BANCO para "${cfg.ambiente}".`), { configuracao: true });
  db.gravarConfig('ambiente', cfg.ambiente);
  const cofre = criarCofre(cfg.chaveMestra), contas = criarContas(db), prod = cfg.ambiente === 'producao';
  let motor; const receita = prod ? new Receita(new Serpro({ ...cfg.serpro, escritorio: cfg.certificado, certificadoDoCliente: (cnpj) => motor.cofreDe(cnpj) })) : receitaSimulada(db);
  motor = criarMotor({ db, receita, cofre, enviarEmail: prod ? criarSmtp(cfg.smtp) : null, baixarNfse: prod ? baixarNfse : null, consultarCnpj: consultar, sefin: cfg.nfse ? new Sefin(cfg.nfse) : null, escritorio: cfg.escritorio, url: cfg.origem });
  if (cfg.admin && !db.um("SELECT 1 FROM usuarios WHERE papel = 'admin'")) contas.criar({ email: cfg.admin, papel: 'admin' }, 'instalação');
  const status = () => ({ ambiente: cfg.ambiente, itens: [
    { nome: 'Consulta de CNPJ', ok: true, detalhe: 'BrasilAPI, com publica.cnpj.ws de reserva' },
    { nome: 'Receita Federal (Integra Contador)', ok: prod, detalhe: prod ? `Certificado do escritório válido até ${cfg.certificado.validoAte}` : 'Simulado: nenhuma declaração é entregue e as guias não valem' },
    { nome: 'NFS-e nacional', ok: prod, detalhe: prod ? 'Emissão, cancelamento e busca diária, com o certificado de cada empresa' : cfg.nfse ? 'Emissão no ambiente de testes do governo: exige o certificado e não tem valor fiscal' : 'Simulada: as notas emitidas não valem' },
    { nome: 'E-mail', ok: prod, detalhe: prod ? `${cfg.smtp.de} por ${cfg.smtp.host}` : 'Simulado: nada é enviado' }, { nome: 'Login com o Google', ok: !!cfg.clientId, detalhe: cfg.origem }] });
  const api = criarApi({ db, motor, contas, receita, status, consultar, raizes: cfg.raizes });

  const limites = new Map();
  function limitar(chave, max) { const m = Math.floor(Date.now() / 60e3); if (limites.size > 20_000) limites.clear(); const x = limites.get(chave); if (!x || x.m !== m) { limites.set(chave, { m, n: 1 }); return; } if (++x.n > max) throw new ErroHttp(429, 'Muitas tentativas. Aguarde um minuto.'); }
  async function corpo(req, max) { let n = 0; const p = []; for await (const c of req) { n += c.length; if (n > max) throw new ErroHttp(413, 'Envio grande demais'); p.push(c); } return Buffer.concat(p).toString('utf8'); }
  const jsonDe = async (req, max) => { if (!/^application\/json\b/.test(req.headers['content-type'] || '')) { if (!Number(req.headers['content-length'])) return {}; throw new ErroHttp(415, 'Envie JSON'); } try { return JSON.parse((await corpo(req, max)) || '{}'); } catch (e) { throw e.status ? e : new ErroHttp(400, 'JSON inválido'); } };

  const servidor = http.createServer(async (req, res) => {
    res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('x-frame-options', 'DENY'); res.setHeader('referrer-policy', 'no-referrer'); res.setHeader('cache-control', 'no-store'); res.setHeader('content-security-policy', CSP);
    if (cfg.origem.startsWith('https:')) res.setHeader('strict-transport-security', 'max-age=31536000');
    const enviar = (s, c, t = 'application/json') => { res.statusCode = s; res.setHeader('content-type', t + (/text|json|svg/.test(t) ? '; charset=utf-8' : '')); res.end(t === 'application/json' ? JSON.stringify(c) : c); }, ir = (l) => { res.statusCode = 303; res.setHeader('location', l); res.end(); };
    const cookie = (n, v, s, site) => res.appendHeader('set-cookie', `${n}=${v}; Path=/; Secure; HttpOnly; SameSite=${site}; Max-Age=${s}`);
    let bruto = req.url.split('?')[0]; const api_ = bruto.startsWith('/api/');
    try {
      // Nenhuma rota usa caminho codificado: %2F, %66..., barras duplas e contrabarras não chegam às regras de acesso.
      if (!/^\/[\w./-]*$/.test(bruto) || bruto.includes('//') || bruto.includes('..')) throw new ErroHttp(404, 'Não encontrado');
      const q = Object.fromEntries(new URLSearchParams(req.url.split('?')[1] || '')), ck = cookies(req.headers.cookie), ip = (cfg.confiarProxy && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim()) || req.socket.remoteAddress, escrita = !['GET', 'HEAD'].includes(req.method);

      if (bruto === '/api/saude') return enviar(200, { ok: true });
      if (bruto === '/api/v1/receitas' && req.method === 'POST') { limitar('t' + ip, 120); return enviar(200, api.receitaPorToken((req.headers.authorization || '').replace(/^Bearer /, ''), await jsonDe(req, 2e6))); }
      // Outro painel do escritório lê o resumo com um token só de leitura. O servidor guarda apenas o SHA-256 dele.
      const doPainel = cfg.painelHash && req.method === 'GET' && /^\/api\/v1\/painel(?:\/guias\/(\d{1,12})\/pdf)?$/.exec(bruto);
      if (doPainel) {
        limitar('p' + ip, 120); const tk = /^Bearer (cvp_[\w-]{43})$/.exec(req.headers.authorization || '')?.[1]; if (!tk || !iguais(sha(tk), cfg.painelHash)) throw new ErroHttp(401, 'Token inválido');
        return doPainel[1] ? enviar(200, Buffer.from(api.pdfDaGuia(doPainel[1]).conteudo), 'application/pdf') : enviar(200, api.resumoExterno());
      }
      if (bruto === '/api/auth/google/entrar' && req.method === 'GET') {
        limitar('l' + ip, 30);
        const v = voltaSegura(q.volta); if (`${new URL(cfg.origem).protocol}//${req.headers.host}` !== cfg.origem) return ir(`${cfg.origem}/api/auth/google/entrar?volta=${encodeURIComponent(v)}`);
        const e = contas.abrirEstado(v); cookie(ESTADO, e.state, 600, 'None');
        return ir('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: cfg.clientId, redirect_uri: cfg.origem + RETORNO, response_type: 'id_token', response_mode: 'form_post', scope: 'openid email profile', state: e.state, nonce: e.nonce, prompt: 'select_account' }));
      }
      if (bruto === RETORNO && req.method === 'POST') {
        limitar('l' + ip, 30); cookie(ESTADO, '', 0, 'None');
        try {
          const origem = req.headers.origin; if (origem && !['https://accounts.google.com', 'null'].includes(origem)) throw Object.assign(new Error('origem do retorno inválida'), { login: true });
          const f = new URLSearchParams(await corpo(req, 20_000)), st = f.get('state') || '';
          if (!ck[ESTADO] || !iguais(ck[ESTADO], st)) throw Object.assign(new Error('login iniciado em outro navegador'), { login: true });
          const e = contas.consumirEstado(st); if (f.get('error')) throw Object.assign(new Error('login cancelado'), { login: true });
          const g = await validarIdToken(f.get('id_token'), { clientId: cfg.clientId, nonce: e.nonce, chave: chaves }), id = contas.resolver(g);
          cookie(SESSAO, contas.abrirSessao(id, g.sub, { ip, navegador: req.headers['user-agent'] }), 12 * 3600, 'Lax'); return ir(voltaSegura(e.volta));
        } catch (e) { if (!e.login && !e.status) console.error('[login]', e); db.auditar(null, 'login_recusado', null, { motivo: e.message.slice(0, 200) }); return ir('/entrar?erro=1'); }
      }
      if (escrita && api_ && req.headers.origin !== cfg.origem) throw new ErroHttp(403, 'Origem não autorizada');
      const usuario = contas.sessao(ck[SESSAO]);
      if (bruto === '/api/auth/sair' && req.method === 'POST') { contas.encerrar(ck[SESSAO]); cookie(SESSAO, '', 0, 'Lax'); return enviar(200, { ok: true }); }
      if (api_) {
        const x = await api.tratar({ metodo: req.method, caminho: bruto, usuario, consulta: q, corpo: escrita && usuario ? await jsonDe(req, 12e6) : {} });
        if (x?.arquivo?.conteudo) { res.setHeader('content-disposition', `${q.baixar || x.arquivo.mime === 'application/xml' ? 'attachment' : 'inline'}; filename="${x.arquivo.nome.replace(/[^\w.-]/g, '_')}"`); return enviar(200, Buffer.from(x.arquivo.conteudo), x.arquivo.mime === 'application/xml' ? 'application/xml' : 'application/pdf'); }
        return enviar(200, x);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new ErroHttp(405, 'Método não permitido');
      if (ESTATICOS[bruto]) return enviar(200, arq(bruto), ESTATICOS[bruto]);
      if (bruto === '/entrar') return usuario ? ir('/') : enviar(200, arq('/entrar.html'), 'text/html');
      if (bruto === '/') return usuario ? enviar(200, arq('/index.html'), 'text/html') : ir('/entrar');
      throw new ErroHttp(404, 'Página não encontrada');
    } catch (e) {
      if (res.headersSent) return res.destroy();
      const s = e.status || (e.serpro ? 502 : 500); if (s === 500) console.error('[erro]', req.method, bruto, e);
      req.resume(); enviar(s, api_ ? { erro: s === 500 ? 'Erro interno' : e.message } : e.message, api_ ? 'application/json' : 'text/plain');
    }
  });
  servidor.headersTimeout = 15_000; servidor.requestTimeout = 120_000;
  return { servidor, db, motor, contas, api, receita };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const cfg = carregarConfig(), { servidor, motor, db } = montar(cfg);
    servidor.listen(cfg.porta, cfg.host, () => console.log(`Contador-pessoal (${cfg.ambiente}) em ${cfg.origem}, porta ${cfg.porta}`));
    const rodar = () => motor.ciclo().then((r) => console.log('[ciclo]', JSON.stringify(r)), (e) => console.error('[ciclo]', e)); setTimeout(rodar, 5000); const t = setInterval(rodar, cfg.intervalo * 60e3);
    for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => { clearInterval(t); servidor.close(() => { db.fechar(); process.exit(0); }); setTimeout(() => process.exit(0), 10_000).unref(); });
  } catch (e) { console.error(e.configuracao ? e.message : e); process.exit(1); }
}
