// Contas: identidade = (provedor, sub). O e-mail só serve de contato e para o primeiro vínculo com uma conta pré-cadastrada.
import { sha, aleatorio } from './google.js';
import { ErroHttp, exigir } from '../nucleo/erro.js';
const HORAS = 12;
const agora = () => new Date().toISOString(), em = (ms) => new Date(Date.now() + ms).toISOString();
const negar = (m) => { throw Object.assign(new Error(m), { login: true }); };

export function criarContas(db) {
  const auditar = db.auditar;
  /** Resolve a conta a partir das claims validadas. Nunca cria conta. */
  function resolver(g) {
    return db.tx(() => {
      const i = db.um("SELECT i.*, u.ativo FROM identidades i JOIN usuarios u ON u.id = i.usuario_id WHERE i.provedor = 'google' AND i.sub = ?", g.sub);
      if (i) {
        if (!i.ativo) negar('conta desativada');
        db.rodar("UPDATE identidades SET ultimo_login = ?, email_contato = CASE WHEN ? THEN ? ELSE email_contato END WHERE provedor = 'google' AND sub = ?", agora(), g.emailVerificado ? 1 : 0, g.email, g.sub);
        return i.usuario_id;
      }
      if (!g.emailVerificado || !g.email) negar('e-mail não verificado no Google');
      const u = db.um('SELECT * FROM usuarios WHERE email = ? AND ativo = 1', g.email);
      if (!u) negar('sem conta para este e-mail');
      if (db.um("SELECT 1 FROM identidades WHERE provedor = 'google' AND usuario_id = ?", u.id)) { auditar(g.email, 'login_recusado_outro_sub'); return null; }
      db.rodar("INSERT INTO identidades (provedor, sub, usuario_id, email_contato, criado_em, ultimo_login) VALUES ('google',?,?,?,?,?)", g.sub, u.id, g.email, agora(), agora());
      if (!u.email_verificado) db.rodar('DELETE FROM sessoes WHERE usuario_id = ?', u.id);
      db.rodar('UPDATE usuarios SET email_verificado = 1, vinculado_em = ?, nome = COALESCE(nome, ?) WHERE id = ?', agora(), g.nome, u.id);
      auditar(u.email, 'vincular_google', null, { sessoes_encerradas: !u.email_verificado });
      return u.id;
    }) ?? negar('este e-mail já está vinculado a outra conta Google');
  }
  function abrirSessao(usuarioId, sub, { ip, navegador } = {}) {
    const t = aleatorio(); db.rodar('DELETE FROM sessoes WHERE expira_em < ?', agora());
    db.rodar('INSERT INTO sessoes VALUES (?,?,?,?,?,?,?)', sha(t), usuarioId, sub, agora(), em(HORAS * 3600e3), ip || null, String(navegador || '').slice(0, 200));
    return t;
  }
  /** Só vale com usuário ativo e a mesma identidade ainda vinculada. */
  const sessao = (t) => (/^[\w-]{43}$/.test(t || '') ? db.um("SELECT u.id, u.email, u.nome, u.papel FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id JOIN identidades i ON i.usuario_id = u.id AND i.sub = s.sub AND i.provedor = 'google' WHERE s.id_hash = ? AND s.expira_em > ? AND u.ativo = 1", sha(t), agora()) : null);
  const encerrar = (t) => t && db.rodar('DELETE FROM sessoes WHERE id_hash = ?', sha(t));

  function abrirEstado(volta) { const state = aleatorio(), nonce = aleatorio(); db.rodar('DELETE FROM oauth_estados WHERE expira_em < ?', agora()); db.rodar('INSERT INTO oauth_estados VALUES (?,?,?,?)', sha(state), nonce, volta, em(600e3)); return { state, nonce }; }
  /** Uso único: o estado é apagado na mesma operação que o lê. */
  function consumirEstado(state) { const e = db.um('DELETE FROM oauth_estados WHERE id_hash = ? RETURNING *', sha(String(state || ''))); return e && e.expira_em > agora() ? e : negar('login expirado ou já usado'); }

  function criar({ email, nome = null, papel }, quem) {
    email = String(email).trim().toLowerCase(); exigir(!db.um('SELECT 1 FROM usuarios WHERE email = ?', email), 'Já existe usuário com este e-mail', 409);
    const id = Number(db.rodar('INSERT INTO usuarios (email, nome, papel, criado_em) VALUES (?,?,?,?)', email, nome, papel, agora()).lastInsertRowid); auditar(quem, 'criar_usuario', null, { email, papel }); return id;
  }
  const outroAdmin = (id) => db.um("SELECT 1 FROM usuarios WHERE papel = 'admin' AND ativo = 1 AND id <> ?", id);
  function alterar(id, { papel, ativo, nome }, quem) {
    const u = db.um('SELECT * FROM usuarios WHERE id = ?', id); exigir(u, 'Usuário não encontrado', 404); const p = papel ?? u.papel, a = ativo === undefined ? u.ativo : ativo ? 1 : 0;
    if (u.papel === 'admin' && u.ativo && (p !== 'admin' || !a) && !outroAdmin(id)) throw new ErroHttp(409, 'É preciso manter ao menos um administrador ativo');
    db.tx(() => { db.rodar('UPDATE usuarios SET papel = ?, ativo = ?, nome = ? WHERE id = ?', p, a, nome ?? u.nome, id); if (!a || p !== u.papel) db.rodar('DELETE FROM sessoes WHERE usuario_id = ?', id); auditar(quem, 'alterar_usuario', null, { email: u.email, papel: p, ativo: a }); });
  }
  function desvincular(id, quem) { db.tx(() => { db.rodar('DELETE FROM identidades WHERE usuario_id = ?', id); db.rodar('UPDATE usuarios SET email_verificado = 0, vinculado_em = NULL WHERE id = ?', id); db.rodar('DELETE FROM sessoes WHERE usuario_id = ?', id); auditar(quem, 'desvincular_google', null, { usuario: id }); }); }
  return { resolver, abrirSessao, sessao, encerrar, abrirEstado, consumirEstado, criar, alterar, desvincular };
}
