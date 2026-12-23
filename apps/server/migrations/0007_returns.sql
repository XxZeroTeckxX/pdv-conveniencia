-- 0007: cancelamento e devolução (Fase 8, D-010, D-040). Cancelamento é a venda inteira;
-- devolução é parte dela, por unidade. O reembolso sai no caixa aberto na hora, em uma ou
-- mais formas. Nada se apaga: a venda cancelada continua gravada, marcada.

-- Cancelamento ou devolução de uma venda. `restock`: voltou ao estoque (1) ou ficou como
-- perda (0). `refund_cents`: o valor devolvido, igual à soma de `return_refunds`.
CREATE TABLE returns (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales (id),
  kind TEXT NOT NULL CHECK (kind IN ('cancellation', 'return')),
  reason TEXT NOT NULL CHECK (
    reason IN ('customer_gave_up', 'defective', 'expired', 'wrong_entry', 'other')
  ),
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 200),
  restock INTEGER NOT NULL CHECK (restock IN (0, 1)),
  cash_session_id INTEGER NOT NULL REFERENCES cash_sessions (id),
  refund_cents INTEGER NOT NULL CHECK (refund_cents >= 0),
  user_id INTEGER REFERENCES users (id),
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  CHECK (reason <> 'other' OR note IS NOT NULL)
) STRICT;

CREATE INDEX returns_sale ON returns (sale_id, id);
CREATE INDEX returns_session ON returns (cash_session_id, id);

-- Dois cancelamentos da mesma venda: recusado pelo próprio banco (seção 6.3).
CREATE UNIQUE INDEX returns_one_cancellation ON returns (sale_id) WHERE kind = 'cancellation';

-- Só com o caixa aberto (o reembolso sai dele) e só de venda ainda não cancelada.
CREATE TRIGGER returns_open_session
BEFORE INSERT ON returns
WHEN (SELECT status FROM cash_sessions WHERE id = NEW.cash_session_id) IS NOT 'open'
BEGIN
  SELECT RAISE(ABORT, 'Reembolso só com o caixa aberto');
END;

CREATE TRIGGER returns_completed_sale
BEFORE INSERT ON returns
WHEN (SELECT status FROM sales WHERE id = NEW.sale_id) IS NOT 'completed'
BEGIN
  SELECT RAISE(ABORT, 'A venda já foi cancelada');
END;

CREATE TRIGGER returns_no_update
BEFORE UPDATE ON returns
BEGIN
  SELECT RAISE(ABORT, 'O cancelamento ou a devolução não pode ser alterado');
END;

CREATE TRIGGER returns_no_delete
BEFORE DELETE ON returns
BEGIN
  SELECT RAISE(ABORT, 'O cancelamento ou a devolução não pode ser apagado');
END;

-- O que voltou de cada item: quantidade, quanto voltou ao estoque (o resto é perda), o
-- valor devolvido e o custo (total e o que voltou aos lotes).
CREATE TABLE return_items (
  id INTEGER PRIMARY KEY,
  return_id INTEGER NOT NULL REFERENCES returns (id),
  sale_item_id INTEGER NOT NULL REFERENCES sale_items (id),
  qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
  restocked_qty_milli INTEGER NOT NULL CHECK (restocked_qty_milli BETWEEN 0 AND qty_milli),
  refund_cents INTEGER NOT NULL CHECK (refund_cents >= 0),
  cost_cents INTEGER NOT NULL CHECK (cost_cents >= 0),
  restocked_cost_cents INTEGER NOT NULL CHECK (restocked_cost_cents >= 0),
  UNIQUE (return_id, sale_item_id)
) STRICT;

CREATE INDEX return_items_sale_item ON return_items (sale_item_id);

-- Itens e reembolsos só entram junto com o cancelamento ou a devolução (o último gravado),
-- e o item precisa ser da venda devolvida.
CREATE TRIGGER return_items_with_return
BEFORE INSERT ON return_items
WHEN NEW.return_id IS NOT (SELECT max(id) FROM returns)
  OR (SELECT sale_id FROM sale_items WHERE id = NEW.sale_item_id)
     IS NOT (SELECT sale_id FROM returns WHERE id = NEW.return_id)
BEGIN
  SELECT RAISE(ABORT, 'Item devolvido só entra junto com a devolução, e da mesma venda');
END;

CREATE TRIGGER return_items_no_update
BEFORE UPDATE ON return_items
BEGIN
  SELECT RAISE(ABORT, 'O item devolvido não pode ser alterado');
END;

CREATE TRIGGER return_items_no_delete
BEFORE DELETE ON return_items
BEGIN
  SELECT RAISE(ABORT, 'O item devolvido não pode ser apagado');
END;

-- Formas do reembolso (resposta do usuário: em cada forma, D-040).
CREATE TABLE return_refunds (
  id INTEGER PRIMARY KEY,
  return_id INTEGER NOT NULL REFERENCES returns (id),
  method TEXT NOT NULL CHECK (method IN ('cash', 'pix', 'debit', 'credit')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  UNIQUE (return_id, method)
) STRICT;

CREATE TRIGGER return_refunds_with_return
BEFORE INSERT ON return_refunds
WHEN NEW.return_id IS NOT (SELECT max(id) FROM returns)
BEGIN
  SELECT RAISE(ABORT, 'Reembolso só entra junto com a devolução');
END;

CREATE TRIGGER return_refunds_no_update
BEFORE UPDATE ON return_refunds
BEGIN
  SELECT RAISE(ABORT, 'O reembolso não pode ser alterado');
END;

CREATE TRIGGER return_refunds_no_delete
BEFORE DELETE ON return_refunds
BEGIN
  SELECT RAISE(ABORT, 'O reembolso não pode ser apagado');
END;

-- Dados do cancelamento na venda. A única mudança aceita na venda passa a ser o
-- cancelamento, uma vez, ligado ao registro de cancelamento dela.
ALTER TABLE sales ADD COLUMN cancelled_at TEXT;
ALTER TABLE sales ADD COLUMN cancelled_by TEXT;
ALTER TABLE sales ADD COLUMN cancellation_id INTEGER REFERENCES returns (id);

CREATE TRIGGER sales_insert_completed
BEFORE INSERT ON sales
WHEN NEW.status IS NOT 'completed' OR NEW.cancelled_at IS NOT NULL
  OR NEW.cancelled_by IS NOT NULL OR NEW.cancellation_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'Venda nova entra concluída, sem cancelamento');
END;

DROP TRIGGER sales_no_update;

CREATE TRIGGER sales_only_cancel
BEFORE UPDATE ON sales
WHEN NOT (
  OLD.status = 'completed' AND NEW.status = 'cancelled'
  AND NEW.cancelled_at IS NOT NULL AND NEW.cancelled_by IS NOT NULL
  AND (
    SELECT sale_id FROM returns WHERE id = NEW.cancellation_id AND kind = 'cancellation'
  ) IS NEW.id
  AND NEW.id = OLD.id AND NEW.client_id = OLD.client_id
  AND NEW.request_hash = OLD.request_hash AND NEW.cash_session_id = OLD.cash_session_id
  AND NEW.business_date = OLD.business_date AND NEW.gross_cents = OLD.gross_cents
  AND NEW.discount_cents = OLD.discount_cents AND NEW.total_cents = OLD.total_cents
  AND NEW.cost_cents = OLD.cost_cents AND NEW.change_cents = OLD.change_cents
  AND NEW.user_id IS OLD.user_id AND NEW.actor = OLD.actor AND NEW.at = OLD.at
)
BEGIN
  SELECT RAISE(ABORT, 'A venda só pode ser cancelada, uma vez');
END;

-- A volta ao estoque fica ligada ao item devolvido.
ALTER TABLE stock_movements ADD COLUMN return_item_id INTEGER REFERENCES return_items (id);

CREATE INDEX stock_movements_return_item ON stock_movements (return_item_id)
WHERE return_item_id IS NOT NULL;
