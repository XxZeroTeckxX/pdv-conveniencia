-- 0002: usuários, sessões de login, auditoria e configurações (Fase 3, D-014, D-035).

-- Usuários: administrador (o filho, que cuida do sistema) e dono (os pais).
-- Ninguém é apagado: a auditoria aponta para o usuário. Desativar é `active = 0`.
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 40),
  role TEXT NOT NULL CHECK (role IN ('admin', 'owner')),
  -- scrypt com sal; nunca o PIN.
  pin_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER users_no_delete
BEFORE DELETE ON users
BEGIN
  SELECT RAISE(ABORT, 'Usuário não pode ser apagado: desative-o');
END;

-- Sessões de login. Guardam o SHA-256 do token, não o token: uma cópia do banco não
-- serve para entrar no sistema.
CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT
) STRICT;

CREATE INDEX auth_sessions_user ON auth_sessions (user_id);

-- Auditoria: quem, quando, o quê, em qual registro, detalhes (JSON) e de qual PC.
-- Só inserção: o próprio banco recusa alterar ou apagar.
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  user_id INTEGER REFERENCES users (id),
  -- Nome de quem fez, como era na hora (ou "sistema", "linha de comando").
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details TEXT CHECK (details IS NULL OR json_valid(details)),
  ip TEXT
) STRICT;

CREATE INDEX audit_log_at ON audit_log (at);
CREATE INDEX audit_log_user ON audit_log (user_id, at);

CREATE TRIGGER audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'A auditoria não pode ser alterada');
END;

CREATE TRIGGER audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'A auditoria não pode ser apagada');
END;

-- Configurações: uma linha por chave, valor em JSON validado pelo esquema do domínio.
-- Chave ausente = valor padrão.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK (json_valid(value)),
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users (id)
) STRICT;
