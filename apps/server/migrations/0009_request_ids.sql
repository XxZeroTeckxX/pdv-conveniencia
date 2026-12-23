-- 0009: identificador do pedido na devolução, na sangria e no suprimento e na baixa de
-- estoque (Fase 11, revisão independente; B-030, B-031). Como na venda (D-039, 0006):
-- client_id: gerado na tela, o mesmo no reenvio, para não gravar de novo quando a resposta
-- se perde; request_hash: o SHA-256 do pedido, para recusar o mesmo identificador com outro
-- conteúdo. Os registros de antes ficam sem identificador (NULL).

ALTER TABLE returns ADD COLUMN client_id TEXT
  CHECK (client_id IS NULL OR length(client_id) BETWEEN 8 AND 64);
ALTER TABLE returns ADD COLUMN request_hash TEXT
  CHECK (request_hash IS NULL OR length(request_hash) = 64);
CREATE UNIQUE INDEX returns_client_id ON returns (client_id) WHERE client_id IS NOT NULL;

ALTER TABLE cash_movements ADD COLUMN client_id TEXT
  CHECK (client_id IS NULL OR length(client_id) BETWEEN 8 AND 64);
ALTER TABLE cash_movements ADD COLUMN request_hash TEXT
  CHECK (request_hash IS NULL OR length(request_hash) = 64);
CREATE UNIQUE INDEX cash_movements_client_id ON cash_movements (client_id)
  WHERE client_id IS NOT NULL;

ALTER TABLE stock_adjustments ADD COLUMN client_id TEXT
  CHECK (client_id IS NULL OR length(client_id) BETWEEN 8 AND 64);
ALTER TABLE stock_adjustments ADD COLUMN request_hash TEXT
  CHECK (request_hash IS NULL OR length(request_hash) = 64);
CREATE UNIQUE INDEX stock_adjustments_client_id ON stock_adjustments (client_id)
  WHERE client_id IS NOT NULL;

-- O lançamento do caixa só muda para ser desfeito: o identificador também não muda.
DROP TRIGGER cash_movements_only_reversal;

CREATE TRIGGER cash_movements_only_reversal
BEFORE UPDATE ON cash_movements
WHEN NOT (
  OLD.reversed_at IS NULL AND NEW.reversed_at IS NOT NULL
  AND NEW.id = OLD.id AND NEW.cash_session_id = OLD.cash_session_id
  AND NEW.type = OLD.type AND NEW.amount_cents = OLD.amount_cents
  AND NEW.reason = OLD.reason AND NEW.user_id IS OLD.user_id
  AND NEW.actor = OLD.actor AND NEW.at = OLD.at
  AND NEW.client_id IS OLD.client_id AND NEW.request_hash IS OLD.request_hash
  AND (SELECT status FROM cash_sessions WHERE id = OLD.cash_session_id) = 'open'
)
BEGIN
  SELECT RAISE(ABORT, 'O lançamento do caixa não pode ser alterado, só desfeito uma vez com o caixa aberto');
END;
