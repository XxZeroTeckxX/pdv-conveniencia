-- 0001: metadados do banco.
-- Guarda o ambiente em que o banco nasceu (development, test ou production) e o
-- identificador da instalação. O servidor recusa abrir banco de outro ambiente (D-004).
-- Tabelas STRICT: o SQLite recusa valor do tipo errado (ex.: número com fração em INTEGER).

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

-- O ambiente de criação nunca muda nem some.
CREATE TRIGGER meta_environment_no_update
BEFORE UPDATE ON meta
WHEN OLD.key = 'environment'
BEGIN
  SELECT RAISE(ABORT, 'O ambiente do banco não pode ser alterado');
END;

CREATE TRIGGER meta_environment_no_delete
BEFORE DELETE ON meta
WHEN OLD.key = 'environment'
BEGIN
  SELECT RAISE(ABORT, 'O ambiente do banco não pode ser apagado');
END;
