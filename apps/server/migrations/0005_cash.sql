-- 0005: caixa (Fase 6, D-008, D-009, D-038): sessões de caixa e os movimentos da gaveta
-- lançados à mão (sangria e suprimento). Dinheiro em centavos; data do caixa "AAAA-MM-DD".

-- Sessão de caixa: uma por data do caixa e uma só aberta de cada vez.
-- Fechar grava a contagem e os totais daquele momento. Reabrir (D-038) limpa o fechamento,
-- que fica na auditoria, e soma um em reopen_count. Nada mais muda e nada é apagado.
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
  -- Totais do sistema no fechamento (vendas, a partir da Fase 7) e o que a maquininha ou o
  -- banco mostrou (vazio = não conferido).
  pix_total_cents INTEGER,
  debit_total_cents INTEGER,
  credit_total_cents INTEGER,
  pix_checked_cents INTEGER CHECK (pix_checked_cents IS NULL OR pix_checked_cents >= 0),
  debit_checked_cents INTEGER CHECK (debit_checked_cents IS NULL OR debit_checked_cents >= 0),
  credit_checked_cents INTEGER CHECK (credit_checked_cents IS NULL OR credit_checked_cents >= 0),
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

-- Um só caixa aberto. Índice único parcial sobre a situação: sobre closed_at vazio não
-- serviria, porque no SQLite dois valores vazios nunca são iguais num índice único.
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

-- Sangria (withdrawal) e suprimento (supply): sempre em dinheiro, com motivo, e só com o
-- caixa aberto. Desfazer um lançamento errado (D-038) não apaga: marca uma vez, com o
-- caixa aberto, e o valor deixa de contar. O reembolso da devolução fica na devolução
-- (Fase 8), não aqui.
CREATE TABLE cash_movements (
  id INTEGER PRIMARY KEY,
  cash_session_id INTEGER NOT NULL REFERENCES cash_sessions (id),
  type TEXT NOT NULL CHECK (type IN ('withdrawal', 'supply')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 200),
  user_id INTEGER REFERENCES users (id),
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  reversed_at TEXT,
  reversed_by TEXT,
  CHECK ((reversed_at IS NULL) = (reversed_by IS NULL))
) STRICT;

CREATE INDEX cash_movements_session ON cash_movements (cash_session_id, id);

CREATE TRIGGER cash_movements_open_session
BEFORE INSERT ON cash_movements
WHEN (SELECT status FROM cash_sessions WHERE id = NEW.cash_session_id) IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'O caixa não está aberto');
END;

CREATE TRIGGER cash_movements_only_reversal
BEFORE UPDATE ON cash_movements
WHEN NOT (
  OLD.reversed_at IS NULL AND NEW.reversed_at IS NOT NULL
  AND NEW.id = OLD.id AND NEW.cash_session_id = OLD.cash_session_id
  AND NEW.type = OLD.type AND NEW.amount_cents = OLD.amount_cents
  AND NEW.reason = OLD.reason AND NEW.user_id IS OLD.user_id
  AND NEW.actor = OLD.actor AND NEW.at = OLD.at
  AND (SELECT status FROM cash_sessions WHERE id = OLD.cash_session_id) = 'open'
)
BEGIN
  SELECT RAISE(ABORT, 'O lançamento do caixa não pode ser alterado, só desfeito uma vez com o caixa aberto');
END;

CREATE TRIGGER cash_movements_no_delete
BEFORE DELETE ON cash_movements
BEGIN
  SELECT RAISE(ABORT, 'O lançamento do caixa não pode ser apagado');
END;
