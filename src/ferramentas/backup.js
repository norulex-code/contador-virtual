// Cópia de segurança consistente com o sistema no ar: node --env-file=.env src/ferramentas/backup.js destino.db
// Sessões não vão na cópia: quem restaurar precisa entrar de novo. Sem a CHAVE_MESTRA, os certificados não abrem: guarde-a em outro lugar.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, chmodSync } from 'node:fs';
const destino = process.argv[2], origem = process.env.BANCO || './dados/contador.db';
if (!destino || existsSync(destino) || !existsSync(origem)) { console.error('Informe um arquivo de destino que ainda não exista. Banco: ' + origem); process.exit(1); }
const o = new DatabaseSync(origem); o.prepare('VACUUM INTO ?').run(destino); o.close(); chmodSync(destino, 0o600);
const c = new DatabaseSync(destino); c.exec('DELETE FROM sessoes; DELETE FROM oauth_estados; VACUUM'); console.log('Cópia íntegra:', c.prepare('PRAGMA integrity_check').get().integrity_check === 'ok', destino); c.close();
