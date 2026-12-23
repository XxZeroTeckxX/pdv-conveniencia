-- 0012: a conferência do Pix e do cartão aceita valor negativo (B-173, D-053). Devolver no Pix
-- uma venda de outro dia, num dia com pouca venda no Pix, deixa o total do dia abaixo de zero, e
-- a pessoa não conseguia dizer que o banco mostrava o mesmo.
--
-- O SQLite não tira um CHECK sem nome de uma tabela: ela é refeita, igual, sem os três. As
-- vendas, as devoluções e os lançamentos apontam para ela, e por isso:
-- - a conferência das chaves fica para o fim da transação (só vale nesta);
-- - a tabela nova nasce já com o nome certo, e cada linha que volta acerta quem aponta para ela.
-- Se alguma ficasse para trás, a transação não se confirmaria, e nada mudaria.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE cash_sessions_copy AS SELECT * FROM cash_sessions;
DROP TABLE cash_sessions;

CREATE TABLE cash_sessions (
  id INTEGER PRIMARY KEY,
  business_date TEXT NOT NULL UNIQUE CHECK (
    length(business_date) = 10 AND date(business_date) IS business_date
  ),
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  opened_at TEXT NOT NULL,
  opened_by_user_id INTEGER REFERENCES users (id),
  opened_by TEXT NOT NULL,
  opening_float_cents INTEGER NOT NULL CHECK (opening_float_cents >= 0),
  -- O que ficou na gaveta no fechamento anterior (D-009); vazio no primeiro caixa.
  suggested_float_cents INTEGER CHECK (suggested_float_cents IS NULL OR suggested_float_cents >= 0),
  reopen_count INTEGER NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  -- Fechamento: tudo preenchido junto, e só no caixa fechado.
  closed_at TEXT,
  closed_by_user_id INTEGER REFERENCES users (id),
  closed_by TEXT,
  -- A contagem por cédula, como foi digitada: {"notes": {"5000": 3}, "coinsCents": 350}.
  cash_count TEXT CHECK (cash_count IS NULL OR json_valid(cash_count)),
  counted_cash_cents INTEGER CHECK (counted_cash_cents IS NULL OR counted_cash_cents >= 0),
  expected_cash_cents INTEGER,
  -- O que ficou na gaveta para o próximo caixa; o resto foi retirado no fechamento.
  left_in_drawer_cents INTEGER CHECK (
    left_in_drawer_cents IS NULL OR left_in_drawer_cents BETWEEN 0 AND counted_cash_cents
  ),
  -- Totais do sistema no fechamento e o que a maquininha ou o banco mostrou (vazio = não
  -- conferido). Os dois podem ser negativos: num dia em que os estornos passam das vendas.
  pix_total_cents INTEGER,
  debit_total_cents INTEGER,
  credit_total_cents INTEGER,
  pix_checked_cents INTEGER,
  debit_checked_cents INTEGER,
  credit_checked_cents INTEGER,
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 400),
  CHECK (
    (
      status = 'open' AND closed_at IS NULL AND closed_by_user_id IS NULL AND closed_by IS NULL
      AND cash_count IS NULL AND counted_cash_cents IS NULL AND expected_cash_cents IS NULL
      AND left_in_drawer_cents IS NULL AND pix_total_cents IS NULL
      AND debit_total_cents IS NULL AND credit_total_cents IS NULL
      AND pix_checked_cents IS NULL AND debit_checked_cents IS NULL
      AND credit_checked_cents IS NULL AND note IS NULL
    )
    OR (
      status = 'closed' AND closed_at IS NOT NULL AND closed_by IS NOT NULL
      AND cash_count IS NOT NULL AND counted_cash_cents IS NOT NULL
      AND expected_cash_cents IS NOT NULL AND left_in_drawer_cents IS NOT NULL
      AND pix_total_cents IS NOT NULL AND debit_total_cents IS NOT NULL
      AND credit_total_cents IS NOT NULL
    )
  )
) STRICT;

INSERT INTO cash_sessions (
  id, business_date, status, opened_at,
  opened_by_user_id, opened_by, opening_float_cents, suggested_float_cents,
  reopen_count, closed_at, closed_by_user_id, closed_by,
  cash_count, counted_cash_cents, expected_cash_cents, left_in_drawer_cents,
  pix_total_cents, debit_total_cents, credit_total_cents, pix_checked_cents,
  debit_checked_cents, credit_checked_cents, note
)
SELECT
  id, business_date, status, opened_at,
  opened_by_user_id, opened_by, opening_float_cents, suggested_float_cents,
  reopen_count, closed_at, closed_by_user_id, closed_by,
  cash_count, counted_cash_cents, expected_cash_cents, left_in_drawer_cents,
  pix_total_cents, debit_total_cents, credit_total_cents, pix_checked_cents,
  debit_checked_cents, credit_checked_cents, note
FROM cash_sessions_copy ORDER BY id;
DROP TABLE cash_sessions_copy;

-- O índice e os gatilhos da 0005 saem com a tabela: voltam iguais.
CREATE UNIQUE INDEX cash_sessions_one_open ON cash_sessions (status) WHERE status = 'open';

CREATE TRIGGER cash_sessions_only_close_or_reopen
BEFORE UPDATE ON cash_sessions
WHEN NOT (
  NEW.id = OLD.id AND NEW.business_date = OLD.business_date
  AND NEW.opened_at = OLD.opened_at AND NEW.opened_by_user_id IS OLD.opened_by_user_id
  AND NEW.opened_by = OLD.opened_by AND NEW.opening_float_cents = OLD.opening_float_cents
  AND NEW.suggested_float_cents IS OLD.suggested_float_cents
  AND (
    (OLD.status = 'open' AND NEW.status = 'closed' AND NEW.reopen_count = OLD.reopen_count)
    OR (OLD.status = 'closed' AND NEW.status = 'open' AND NEW.reopen_count = OLD.reopen_count + 1)
  )
)
BEGIN
  SELECT RAISE(ABORT, 'O caixa só pode ser fechado ou reaberto');
END;

CREATE TRIGGER cash_sessions_no_delete
BEFORE DELETE ON cash_sessions
BEGIN
  SELECT RAISE(ABORT, 'O caixa não pode ser apagado');
END;
