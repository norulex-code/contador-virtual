CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, nome TEXT, papel TEXT NOT NULL CHECK (papel IN ('admin','contador','leitor','cliente')),
  ativo INTEGER NOT NULL DEFAULT 1, email_verificado INTEGER NOT NULL DEFAULT 0, vinculado_em TEXT, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS identidades (provedor TEXT NOT NULL, sub TEXT NOT NULL, usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  email_contato TEXT, criado_em TEXT, ultimo_login TEXT, PRIMARY KEY (provedor, sub), UNIQUE (provedor, usuario_id));
CREATE TABLE IF NOT EXISTS sessoes (id_hash TEXT PRIMARY KEY, usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE, sub TEXT NOT NULL,
  criada_em TEXT NOT NULL, expira_em TEXT NOT NULL, ip TEXT, navegador TEXT);
CREATE TABLE IF NOT EXISTS oauth_estados (id_hash TEXT PRIMARY KEY, nonce TEXT NOT NULL, volta TEXT, expira_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS auditoria (id INTEGER PRIMARY KEY, em TEXT NOT NULL, quem TEXT, acao TEXT NOT NULL, cliente_id INTEGER, detalhe TEXT);
CREATE TABLE IF NOT EXISTS config (chave TEXT PRIMARY KEY, valor TEXT);

CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY, cnpj TEXT NOT NULL UNIQUE, razao TEXT NOT NULL, fantasia TEXT, uf TEXT, municipio TEXT, cod_ibge TEXT, cod_tom TEXT,
  inicio_atividade TEXT, cnae TEXT, cnae_descricao TEXT, cnaes TEXT, situacao_cadastral TEXT,
  regime TEXT NOT NULL CHECK (regime IN ('MEI','SIMPLES','PRESUMIDO','REAL','INDEFINIDO')),
  email TEXT, telefone TEXT, ativo INTEGER NOT NULL DEFAULT 1,
  modo TEXT NOT NULL DEFAULT 'automatico' CHECK (modo IN ('automatico','revisao')),
  classificacao_ok INTEGER NOT NULL DEFAULT 0, primeira_ok INTEGER NOT NULL DEFAULT 0,
  acesso TEXT NOT NULL DEFAULT 'procuracao' CHECK (acesso IN ('procuracao','certificado')), acesso_em TEXT, acesso_erro TEXT,
  desde TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', nsu_nfse INTEGER NOT NULL DEFAULT 0, sinc_nfse_em TEXT, mensagens_em TEXT, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS acessos_portal (usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, PRIMARY KEY (usuario_id, cliente_id));
CREATE TABLE IF NOT EXISTS certificados (cliente_id INTEGER PRIMARY KEY REFERENCES clientes(id) ON DELETE CASCADE, titular TEXT, cnpj TEXT NOT NULL, valido_ate TEXT NOT NULL, cofre TEXT NOT NULL, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tokens_api (id_hash TEXT PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, nome TEXT, criado_em TEXT NOT NULL, usado_em TEXT);

CREATE TABLE IF NOT EXISTS documentos (
  id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT NOT NULL, tipo TEXT NOT NULL, chave TEXT NOT NULL,
  numero TEXT, data TEXT, tomador TEXT, tomador_doc TEXT, descricao TEXT, valor INTEGER NOT NULL, anexo TEXT, mercado TEXT NOT NULL DEFAULT 'interno', tratamentos TEXT NOT NULL DEFAULT '[]',
  cancelado INTEGER NOT NULL DEFAULT 0, origem TEXT NOT NULL, criado_em TEXT NOT NULL, UNIQUE (cliente_id, chave));
CREATE INDEX IF NOT EXISTS ix_doc ON documentos (cliente_id, comp);
-- Notas de antes do início do acompanhamento: só para o resumo por cliente. Nunca entram no cálculo do imposto.
CREATE TABLE IF NOT EXISTS notas_anteriores (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT NOT NULL, chave TEXT NOT NULL, numero TEXT, data TEXT,
  tomador TEXT, tomador_doc TEXT, descricao TEXT, valor INTEGER NOT NULL, cancelado INTEGER NOT NULL DEFAULT 0, manual INTEGER NOT NULL DEFAULT 0, criado_em TEXT NOT NULL, UNIQUE (cliente_id, chave));
CREATE TABLE IF NOT EXISTS competencias (cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT NOT NULL,
  interno INTEGER, externo INTEGER, folha INTEGER, confirmada INTEGER NOT NULL DEFAULT 0, confirmada_por TEXT, confirmada_em TEXT, PRIMARY KEY (cliente_id, comp));
CREATE TABLE IF NOT EXISTS lancamentos (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('OUTRAS_RECEITAS','DEDUCAO','CUSTO','DESPESA','ADICAO','EXCLUSAO','CREDITO','RETENCAO_IRPJ','RETENCAO_CSLL')), valor INTEGER NOT NULL, descricao TEXT, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pessoas (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, nome TEXT NOT NULL,
  tipo TEXT NOT NULL CHECK (tipo IN ('EMPREGADO','PROLABORE')), salario INTEGER NOT NULL, dependentes INTEGER NOT NULL DEFAULT 0, desde TEXT NOT NULL, ate TEXT);

CREATE TABLE IF NOT EXISTS apuracoes (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'aberta' CHECK (estado IN ('aberta','revisao','transmitindo','incerta','transmitida','concluida')),
  resultado TEXT, total INTEGER, oficial TEXT, total_oficial INTEGER, declaracao_id TEXT, transmitida_em TEXT, aprovada_por TEXT, aprovada_total INTEGER, hash TEXT, retificar INTEGER NOT NULL DEFAULT 0, atualizada_em TEXT NOT NULL, UNIQUE (cliente_id, comp));
CREATE TABLE IF NOT EXISTS guias (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT NOT NULL, tipo TEXT NOT NULL, codigo TEXT, descricao TEXT NOT NULL,
  valor INTEGER NOT NULL, multa INTEGER NOT NULL DEFAULT 0, juros INTEGER NOT NULL DEFAULT 0, vencimento TEXT NOT NULL, pagar_ate TEXT, numero TEXT, linha TEXT,
  origem TEXT NOT NULL CHECK (origem IN ('oficial','simulada')), estado TEXT NOT NULL CHECK (estado IN ('emitida','enviada','paga','substituida')), arquivo_id INTEGER, emitida_em TEXT NOT NULL, enviada_em TEXT, paga_em TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ux_guia ON guias (cliente_id, comp, tipo) WHERE estado <> 'substituida';
CREATE TABLE IF NOT EXISTS arquivos (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT, tipo TEXT NOT NULL, nome TEXT NOT NULL, mime TEXT NOT NULL, conteudo BLOB NOT NULL, criado_em TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS envios (id INTEGER PRIMARY KEY, chave TEXT NOT NULL UNIQUE, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, guia_id INTEGER, destino TEXT NOT NULL, assunto TEXT NOT NULL, texto TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente','enviado','simulado','falhou')), tentativas INTEGER NOT NULL DEFAULT 0, proxima TEXT, erro TEXT, criado_em TEXT NOT NULL, enviado_em TEXT);
CREATE TABLE IF NOT EXISTS excecoes (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT NOT NULL DEFAULT '', codigo TEXT NOT NULL, gravidade TEXT NOT NULL DEFAULT 'media',
  titulo TEXT NOT NULL, detalhe TEXT, aprovavel INTEGER NOT NULL DEFAULT 0, criada_em TEXT NOT NULL, resolvida_em TEXT, resolvida_por TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS ux_exc ON excecoes (cliente_id, comp, codigo) WHERE resolvida_em IS NULL;
CREATE TABLE IF NOT EXISTS eventos (id INTEGER PRIMARY KEY, em TEXT NOT NULL, cliente_id INTEGER REFERENCES clientes(id) ON DELETE CASCADE, comp TEXT, tipo TEXT NOT NULL, texto TEXT NOT NULL);

-- Notas de serviço emitidas pela plataforma. A linha é gravada antes do envio: um envio sem resposta nunca é repetido às cegas.
CREATE TABLE IF NOT EXISTS notas (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, pedido TEXT NOT NULL, serie INTEGER NOT NULL, numero INTEGER NOT NULL, id_dps TEXT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('enviando','incerta','emitida','recusada','cancelando','cancelada')), comp TEXT NOT NULL, data TEXT NOT NULL, valor INTEGER NOT NULL, dados TEXT NOT NULL, dps TEXT NOT NULL,
  chave TEXT, numero_nfse TEXT, xml TEXT, erro TEXT, cancelamento TEXT, quem TEXT NOT NULL, criada_em TEXT NOT NULL, tentada_em TEXT NOT NULL, emitida_em TEXT, cancelada_em TEXT, UNIQUE (cliente_id, pedido), UNIQUE (cliente_id, serie, numero));
CREATE INDEX IF NOT EXISTS ix_nota ON notas (cliente_id, id);
-- Clientes que recebem a mesma nota todo mês. `dados` guarda o corpo da nota, com {mes} e {ano} na descrição.
CREATE TABLE IF NOT EXISTS notas_mensais (id INTEGER PRIMARY KEY, cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE, doc TEXT NOT NULL, valor INTEGER NOT NULL, dia INTEGER, dados TEXT NOT NULL,
  desde TEXT NOT NULL, ate TEXT, criado_em TEXT NOT NULL);
