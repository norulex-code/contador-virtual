import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { agoraISO } from './nucleo/datas.js';

export function abrirBanco(caminho = ':memory:') {
  const sql = new DatabaseSync(caminho);
  sql.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;' + (caminho === ':memory:' ? '' : 'PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;'));
  sql.exec(readFileSync(new URL('./esquema.sql', import.meta.url), 'utf8'));
  if (!sql.prepare('PRAGMA table_info(documentos)').all().some((c) => c.name === 'tomador_doc')) sql.exec('ALTER TABLE documentos ADD COLUMN tomador_doc TEXT'); // bancos criados antes do resumo por cliente
  const cache = new Map();
  const st = (q) => { let s = cache.get(q); if (!s) cache.set(q, (s = sql.prepare(q))); return s; };
  let nivel = 0;
  const db = {
    sql,
    um: (q, ...p) => st(q).get(...p) ?? null,
    todos: (q, ...p) => st(q).all(...p),
    rodar: (q, ...p) => st(q).run(...p),
    /** Transação síncrona: tudo ou nada. */
    tx(f) {
      if (nivel) return f();
      sql.exec('BEGIN IMMEDIATE'); nivel++;
      try { const r = f(); sql.exec('COMMIT'); return r; } catch (e) { sql.exec('ROLLBACK'); throw e; } finally { nivel--; }
    },
    config: (k, padrao = null) => db.um('SELECT valor FROM config WHERE chave = ?', k)?.valor ?? padrao,
    gravarConfig: (k, v) => db.rodar('INSERT INTO config VALUES (?, ?) ON CONFLICT (chave) DO UPDATE SET valor = excluded.valor', k, String(v)),
    auditar: (quem, acao, clienteId = null, detalhe = null) => db.rodar('INSERT INTO auditoria (em, quem, acao, cliente_id, detalhe) VALUES (?,?,?,?,?)', agoraISO(), quem, acao, clienteId, detalhe && JSON.stringify(detalhe)),
    evento: (clienteId, comp, tipo, texto) => db.rodar('INSERT INTO eventos (em, cliente_id, comp, tipo, texto) VALUES (?,?,?,?,?)', agoraISO(), clienteId, comp, tipo, texto),
    fechar: () => sql.close(),
  };
  return db;
}
