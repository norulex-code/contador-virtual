import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash, createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { abrirBanco } from '../src/banco.js';
import { montar } from '../src/servidor.js';
import { criarChaves, validarIdToken, voltaSegura } from '../src/auth/google.js';
import { CADASTRO, CNPJ } from './apoio/ambiente.js';
import { fixarRelogio } from '../src/nucleo/datas.js';

const CID = '123-abc.apps.googleusercontent.com', par = generateKeyPairSync('rsa', { modulusLength: 2048 }), outro = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...par.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] }, b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (c, { h = {}, k = par.privateKey } = {}) => { const p = b({ alg: 'RS256', kid: 'k1', ...h }) + '.' + b(c); return p + '.' + sign('RSA-SHA256', Buffer.from(p), k).toString('base64url'); };
const claims = (o = {}) => { const s = Math.floor(Date.now() / 1000), c = { iss: 'https://accounts.google.com', aud: CID, azp: CID, sub: 'g-1', email: 'admin@x.com', email_verified: true, nonce: 'N', iat: s, exp: s + 3600, ...o }; for (const k in c) if (c[k] === undefined) delete c[k]; return c; };
const chaves = () => criarChaves(async () => ({ jwks }));
const val = (t) => validarIdToken(t, { clientId: CID, nonce: 'N', chave: chaves() });

test('ID Token válido devolve sub e e-mail', async () => { const r = await val(jwt(claims())); assert.equal(r.sub, 'g-1'); assert.equal(r.emailVerificado, true); });
const s = () => Math.floor(Date.now() / 1000);
for (const [nome, t] of [
  ['assinatura adulterada', () => { const [a, , c] = jwt(claims()).split('.'); return `${a}.${b(claims({ sub: 'invasor' }))}.${c}`; }], ['outra chave', () => jwt(claims(), { k: outro.privateKey })],
  ['alg none', () => b({ alg: 'none', kid: 'k1' }) + '.' + b(claims()) + '.'], ['HS256 com a chave pública', () => { const p = b({ alg: 'HS256', kid: 'k1' }) + '.' + b(claims()); return p + '.' + createHmac('sha256', par.publicKey.export({ type: 'spki', format: 'pem' })).update(p).digest('base64url'); }],
  ['kid desconhecido', () => jwt(claims(), { h: { kid: 'zz' } })], ['iss errado', () => jwt(claims({ iss: 'https://evil.com' }))], ['aud errado', () => jwt(claims({ aud: 'outro' }))], ['aud em lista', () => jwt(claims({ aud: [CID, 'x'] }))], ['azp errado', () => jwt(claims({ azp: 'outro' }))],
  ['expirado', () => jwt(claims({ exp: s() - 120 }))], ['iat no futuro', () => jwt(claims({ iat: s() + 600 }))], ['nonce trocado', () => jwt(claims({ nonce: 'M' }))], ['sem nonce', () => jwt(claims({ nonce: undefined }))], ['sem sub', () => jwt(claims({ sub: undefined }))], ['vazio', () => ''],
]) test('ID Token recusado: ' + nome, () => assert.rejects(val(t()), (e) => e.login === true));
test('JWKS: rotação de chave é percebida e kid inventado não gera buscas em série', async () => {
  let n = 0, atual = { keys: [] }; const c = criarChaves(async () => { n++; return { jwks: atual, maxAge: 0 }; }); await assert.rejects(c('k1')); atual = jwks; assert.ok(await c('k1')); let m = 0; const d = criarChaves(async () => { m++; return { jwks }; }); await d('k1'); for (let i = 0; i < 5; i++) await assert.rejects(d('x' + i)); assert.equal(m, 1);
});
test('volta só aceita caminho relativo', () => { for (const v of ['//evil.com', '/\\evil', 'https://evil.com', '/a%2F', '/a\nb', undefined, 'x']) assert.equal(voltaSegura(v), '/'); assert.equal(voltaSegura('/#/clientes/1'), '/#/clientes/1'); });

async function subir({ semAdmin, painelHash = '' } = {}) {
  fixarRelogio('2026-11-10'); const db = abrirBanco(), cfg = { ambiente: 'simulado', chaveMestra: randomBytes(32).toString('base64'), origem: 'https://painel.exemplo.com', clientId: CID, admin: semAdmin ? '' : 'admin@x.com', escritorio: 'E', banco: ':memory:', painelHash };
  const app = montar(cfg, { db, chaves: chaves(), consultar: async () => CADASTRO }); app.servidor.listen(0, '127.0.0.1'); await once(app.servidor, 'listening'); const porta = app.servidor.address().port;
  const pedir = (metodo, caminho, { cookie, corpo, origem = cfg.origem, tipo = 'application/json', host = 'painel.exemplo.com', ...h } = {}) => new Promise((ok, erro) => { const c = corpo === undefined ? null : typeof corpo === 'string' ? corpo : JSON.stringify(corpo); const r = http.request({ port: porta, method: metodo, path: caminho, headers: { host, ...(origem && metodo !== 'GET' ? { origin: origem } : {}), ...(cookie ? { cookie } : {}), ...(c != null ? { 'content-type': tipo, 'content-length': Buffer.byteLength(c) } : {}), ...h } }, (res) => { const p = []; res.on('data', (d) => p.push(d)); res.on('end', () => { const t = Buffer.concat(p).toString(); let j = null; try { j = JSON.parse(t); } catch { /* html */ } ok({ s: res.statusCode, h: res.headers, t, j, ck: (res.headers['set-cookie'] || []) }); }); }); r.on('error', erro); r.end(c ?? undefined); });
  const inicio = async (volta = '/') => { const r = await pedir('GET', '/api/auth/google/entrar?volta=' + encodeURIComponent(volta)), u = new URL(r.h.location); return { cookie: r.ck[0].split(';')[0], bruto: r.ck[0], state: u.searchParams.get('state'), nonce: u.searchParams.get('nonce'), u }; };
  const voltar = (i, c = {}, o = {}, extra = {}) => pedir('POST', '/api/auth/google/retorno', { cookie: i.cookie, origem: 'https://accounts.google.com', tipo: 'application/x-www-form-urlencoded', corpo: new URLSearchParams({ state: i.state, id_token: jwt(claims({ nonce: i.nonce, ...c })), ...extra }).toString(), ...o });
  const entrar = async (c) => { const r = await voltar(await inicio(), c); const k = r.ck.find((x) => x.startsWith('__Host-cv_sessao=')); return { r, cookie: k?.split(';')[0], bruto: k }; };
  return { ...app, pedir, inicio, voltar, entrar, fim: () => { app.servidor.closeAllConnections(); app.servidor.close(); } };
}
const recusou = (r) => { assert.equal(r.h.location, '/entrar?erro=1'); assert.ok(!r.ck.some((c) => c.startsWith('__Host-cv_sessao='))); };

test('login completo: parâmetros, cookies e sessão', async (t) => {
  const a = await subir(); t.after(a.fim); const i = await a.inicio('/#/guias');
  assert.equal(i.u.searchParams.get('redirect_uri'), 'https://painel.exemplo.com/api/auth/google/retorno'); assert.equal(i.u.searchParams.get('response_type'), 'id_token'); assert.match(i.bruto, /^__Host-.*Secure; HttpOnly; SameSite=None/);
  const r = await a.voltar(i); assert.equal(r.h.location, '/#/guias'); const k = r.ck.find((x) => x.startsWith('__Host-cv_sessao=')); assert.match(k, /Path=\/; Secure; HttpOnly; SameSite=Lax/);
  const eu = await a.pedir('GET', '/api/eu', { cookie: k.split(';')[0] }); assert.equal(eu.j.papel, 'admin'); assert.equal(eu.h['cache-control'], 'no-store'); assert.equal(eu.h['x-frame-options'], 'DENY');
  assert.ok(!a.db.um('SELECT id_hash FROM sessoes').id_hash.includes(k.split(/[=;]/)[1])); assert.ok(a.db.um("SELECT 1 FROM auditoria WHERE acao = 'vincular_google'"));
});
test('state: outro navegador, reutilizado, outra origem; e-mail do formulário ignorado', async (t) => {
  const a = await subir(); t.after(a.fim); const i = await a.inicio(), j = await a.inicio();
  recusou(await a.voltar(i, {}, { cookie: j.cookie })); recusou(await a.voltar(i, {}, { cookie: undefined })); recusou(await a.voltar(i, {}, { origem: 'https://evil.com' }));
  const ok = await a.voltar(i); assert.equal(ok.h.location, '/'); recusou(await a.voltar(i));
  const k = await a.inicio(); recusou(await a.voltar(k, { sub: 'g-9', email: 'estranho@x.com' }, {}, { email: 'admin@x.com' }));
});
test('início fora da origem oficial é levado para ela, sem criar state', async (t) => { const a = await subir(); t.after(a.fim); const r = await a.pedir('GET', '/api/auth/google/entrar', { host: 'outro.com' }); assert.match(r.h.location, /^https:\/\/painel\.exemplo\.com\/api\/auth/); assert.equal(r.ck.length, 0); assert.equal(a.db.um('SELECT COUNT(*) n FROM oauth_estados').n, 0); });
test('identidade é o sub: e-mail novo mantém a conta; e-mail reciclado não entra', async (t) => {
  const a = await subir(); t.after(a.fim); await a.entrar(); const n = await a.entrar({ email: 'novo@x.com' }); assert.ok(n.cookie); assert.equal(a.db.um('SELECT email_contato FROM identidades').email_contato, 'novo@x.com'); assert.equal(a.db.um('SELECT COUNT(*) n FROM usuarios').n, 1);
  recusou((await a.entrar({ sub: 'g-2' })).r); assert.equal(a.db.um('SELECT COUNT(*) n FROM identidades').n, 1); assert.ok(a.db.um("SELECT 1 FROM auditoria WHERE acao = 'login_recusado_outro_sub'"));
});
test('e-mail não verificado e conta inexistente não entram; nada é criado', async (t) => { const a = await subir(); t.after(a.fim); recusou((await a.entrar({ email_verified: false })).r); recusou((await a.entrar({ email_verified: 'true' })).r); recusou((await a.entrar({ email: 'x@y.com' })).r); assert.equal(a.db.um('SELECT COUNT(*) n FROM identidades').n, 0); assert.equal(a.db.um('SELECT COUNT(*) n FROM usuarios').n, 1); });
test('conta não confirmada perde as sessões no vínculo, e o vínculo é atômico', async (t) => {
  const a = await subir(); t.after(a.fim); a.db.rodar("INSERT INTO sessoes VALUES ('velha', 1, 's', '2020', '2999', null, null)");
  a.db.sql.exec("CREATE TRIGGER falha BEFORE UPDATE ON usuarios BEGIN SELECT RAISE(ABORT, 'teste'); END"); recusou((await a.entrar()).r); assert.equal(a.db.um('SELECT COUNT(*) n FROM identidades').n, 0); assert.ok(a.db.um("SELECT 1 FROM sessoes WHERE id_hash = 'velha'"));
  a.db.sql.exec('DROP TRIGGER falha'); assert.ok((await a.entrar()).cookie); assert.equal(a.db.um("SELECT 1 FROM sessoes WHERE id_hash = 'velha'"), null); assert.equal(a.db.um('SELECT email_verificado v FROM usuarios').v, 1);
});
test('desvincular, desativar, expirar e sair derrubam a sessão', async (t) => {
  const a = await subir(); t.after(a.fim); const { cookie } = await a.entrar(), eu = async (c) => (await a.pedir('GET', '/api/eu', { cookie: c })).s; assert.equal(await eu(cookie), 200);
  const id = a.contas.criar({ email: 'c@x.com', papel: 'contador' }, 't'), c = await a.entrar({ sub: 'g-c', email: 'c@x.com' }); assert.equal(await eu(c.cookie), 200);
  assert.equal((await a.pedir('POST', `/api/usuarios/${id}/desvincular`, { cookie })).s, 200); assert.equal(await eu(c.cookie), 401); assert.equal(a.db.um('SELECT email_verificado v FROM usuarios WHERE id = ?', id).v, 0);
  const d = await a.entrar({ sub: 'g-c', email: 'c@x.com' }); a.db.rodar('UPDATE usuarios SET ativo = 0 WHERE id = ?', id); assert.equal(await eu(d.cookie), 401); recusou((await a.entrar({ sub: 'g-c', email: 'c@x.com' })).r);
  assert.equal((await a.pedir('PATCH', '/api/usuarios/1', { cookie, corpo: { ativo: false } })).s, 409);
  const e = await a.entrar(); a.db.rodar("UPDATE sessoes SET expira_em = '2020' WHERE usuario_id = 1"); assert.equal(await eu(e.cookie), 401);
  const f = await a.entrar(); assert.equal((await a.pedir('POST', '/api/auth/sair', { cookie: f.cookie })).s, 200); assert.equal(await eu(f.cookie), 401);
});
test('escritas exigem a origem oficial; sem sessão, 401; caminhos codificados, 404', async (t) => {
  const a = await subir(); t.after(a.fim); const { cookie } = await a.entrar();
  for (const origem of [null, 'https://evil.com', 'null', 'http://painel.exemplo.com']) assert.equal((await a.pedir('POST', '/api/ciclo', { cookie, origem })).s, 403); assert.equal((await a.pedir('POST', '/api/ciclo', { cookie })).s, 200);
  for (const c of ['/api/eu', '/api/clientes', '/api/arquivos/1', '/api/painel']) assert.equal((await a.pedir('GET', c)).s, 401);
  for (const c of ['/api%2Feu', '/%61pi/eu', '/api/clientes%2F1', '//api/eu', '/api/../eu', '/%2e%2e/src/api.js', '/index.html', '/src/api.js']) assert.equal((await a.pedir('GET', c, { cookie })).s, 404, c);
  assert.equal((await a.pedir('GET', '/')).h.location, '/entrar');
});
test('papéis: cliente só vê a própria empresa e não aprova; leitor não altera', async (t) => {
  const a = await subir(); t.after(a.fim); const { cookie } = await a.entrar();
  const n = await a.pedir('POST', '/api/clientes', { cookie, corpo: { cnpj: CNPJ(1), email: 'cli@x.com' } }); assert.equal(n.s, 200, n.t); await a.pedir('POST', '/api/clientes', { cookie, corpo: { cnpj: CNPJ(2), email: 'outro@x.com' } });
  const c = (await a.entrar({ sub: 'g-cli', email: 'cli@x.com' })).cookie, G = (p) => a.pedir('GET', p, { cookie: c }), P = (p, corpo) => a.pedir('POST', p, { cookie: c, corpo });
  assert.equal((await G('/api/clientes/1')).s, 200); assert.equal((await G('/api/clientes/2')).s, 404); assert.equal((await G('/api/clientes')).s, 403); assert.equal((await G('/api/excecoes')).s, 403); assert.equal((await G('/api/usuarios')).s, 403);
  assert.equal((await P('/api/clientes/2/receita', { comp: '2026-10', linhas: [] })).s, 404); assert.equal((await P('/api/clientes/1/apuracoes/2026-10/aprovar', { total: 1 })).s, 403);
  const priv = (await G('/api/clientes/1')).j; for (const k of ['excecoes', 'eventos', 'config', 'pessoas', 'tokens', 'certificado']) assert.equal(priv[k], undefined, k);
  assert.equal((await P('/api/clientes/1/receita', { comp: '2026-10', linhas: [{ valor: 1000, anexo: 'III' }] })).s, 200); assert.equal(a.db.um('SELECT anexo FROM documentos').anexo, null);
  a.db.rodar("INSERT INTO arquivos (cliente_id, tipo, nome, mime, conteudo, criado_em) VALUES (2,'GUIA','x.pdf','application/pdf',?, 'x')", Buffer.from('%PDF-')); assert.equal((await G('/api/arquivos/' + a.db.um('SELECT MAX(id) i FROM arquivos').i)).s, 404);
  a.contas.criar({ email: 'l@x.com', papel: 'leitor' }, 't'); const l = (await a.entrar({ sub: 'g-l', email: 'l@x.com' })).cookie; assert.equal((await a.pedir('GET', '/api/clientes', { cookie: l })).s, 200); assert.equal((await a.pedir('PATCH', '/api/clientes/1', { cookie: l, corpo: { modo: 'revisao' } })).s, 403);
});
test('token do ERP: escreve só faturamento da própria empresa e pode ser revogado', async (t) => {
  const a = await subir(); t.after(a.fim); const { cookie } = await a.entrar(); await a.pedir('POST', '/api/clientes', { cookie, corpo: { cnpj: CNPJ(1), email: 'cli@x.com' } }); const { token } = (await a.pedir('POST', '/api/clientes/1/tokens', { cookie, corpo: { nome: 'ERP' } })).j;
  const env = (c, tk = token) => a.pedir('POST', '/api/v1/receitas', { corpo: c, authorization: 'Bearer ' + tk, origem: null }), l = { receitas: [{ id: '1', data: '2026-10-05', valor: 5000 }] };
  assert.deepEqual((await env(l)).j, { recebidas: 1, novas: 1 }); assert.deepEqual((await env(l)).j, { recebidas: 1, novas: 0 }); assert.equal((await env(l, 'cv_x')).s, 401); assert.equal((await env({ receitas: [{ id: '2', data: '2026-02-31', valor: 1 }] })).s, 400); assert.equal((await env({ receitas: [{ id: '2', data: '2026-10-01', valor: -5 }] })).s, 400);
  assert.equal((await a.pedir('GET', '/api/clientes/1', { authorization: 'Bearer ' + token })).s, 401); const d = (await a.pedir('GET', '/api/clientes/1', { cookie })).j; assert.ok(!JSON.stringify(d).includes(token)); await a.pedir('DELETE', '/api/clientes/1/tokens/' + d.tokens[0].id, { cookie }); assert.equal((await env(l)).s, 401);
});
test('token do painel: só leitura, desligado por padrão e sem dados sensíveis', async (t) => {
  const tk = 'cvp_' + randomBytes(32).toString('base64url'), a = await subir({ painelHash: createHash('sha256').update(tk).digest('hex') }); t.after(a.fim); const { cookie } = await a.entrar(), le = (c, k = tk, m = 'GET') => a.pedir(m, c, { authorization: 'Bearer ' + k });
  await a.pedir('POST', '/api/clientes', { cookie, corpo: { cnpj: CNPJ(1), email: 'cli@x.com' } });
  const g = (await a.pedir('POST', '/api/clientes/1/guias', { cookie, corpo: { pdf: Buffer.from('%PDF-1.4 teste').toString('base64'), tipo: 'ISS', comp: '2026-10', descricao: 'ISS', valor: 12345, vencimento: '2026-11-20' } })).j.id;
  const r = await le('/api/v1/painel'); assert.equal(r.s, 200); assert.equal(r.j.ambiente, 'simulado'); assert.equal(r.j.comp, '2026-10'); assert.equal(r.j.clientes.length, 1); assert.deepEqual([r.j.guias[0].id, r.j.guias[0].valor, r.j.guias[0].pdf], [g, 12345, 1]); assert.ok(r.j.pendencias.length); assert.ok(!/cli@x\.com|certificado"|folha/.test(JSON.stringify(r.j)));
  assert.match((await le(`/api/v1/painel/guias/${g}/pdf`)).h['content-type'], /pdf/); assert.equal((await le('/api/v1/painel/guias/999/pdf')).s, 404);
  for (const k of ['', 'x', tk + 'a', 'cvp_' + 'A'.repeat(43)]) assert.equal((await le('/api/v1/painel', k)).s, 401);
  assert.equal((await le('/api/clientes')).s, 401); assert.notEqual((await le('/api/v1/painel', tk, 'POST')).s, 200);
  const d = await subir(); t.after(d.fim); assert.notEqual((await d.pedir('GET', '/api/v1/painel', { authorization: 'Bearer ' + tk })).s, 200);
});
test('banco de simulação não abre em produção', async () => { const db = abrirBanco(); db.gravarConfig('ambiente', 'simulado'); assert.throws(() => montar({ ambiente: 'producao', chaveMestra: randomBytes(32).toString('base64') }, { db }), /outro arquivo/); });
