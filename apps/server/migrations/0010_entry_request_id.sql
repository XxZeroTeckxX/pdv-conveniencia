-- 0010: identificador do pedido na entrada de mercadoria (B-097). Como na venda (0006) e na
-- baixa de estoque (0009): client_id é gerado na tela e o mesmo no reenvio, para a entrada não
-- entrar duas vezes no estoque quando a resposta se perde; request_hash é o SHA-256 do pedido,
-- para recusar o mesmo identificador com outro conteúdo. As entradas de antes ficam sem (NULL).

ALTER TABLE stock_entries ADD COLUMN client_id TEXT
  CHECK (client_id IS NULL OR length(client_id) BETWEEN 8 AND 64);
ALTER TABLE stock_entries ADD COLUMN request_hash TEXT
  CHECK (request_hash IS NULL OR length(request_hash) = 64);
CREATE UNIQUE INDEX stock_entries_client_id ON stock_entries (client_id)
  WHERE client_id IS NOT NULL;

-- A entrada só muda para ser desfeita: o identificador também não muda.
DROP TRIGGER stock_entries_only_reversal;

CREATE TRIGGER stock_entries_only_reversal
BEFORE UPDATE ON stock_entries
WHEN NOT (
  OLD.reversed_at IS NULL AND NEW.reversed_at IS NOT NULL
  AND NEW.id = OLD.id AND NEW.note IS OLD.note AND NEW.user_id IS OLD.user_id
  AND NEW.actor = OLD.actor AND NEW.at = OLD.at
  AND NEW.client_id IS OLD.client_id AND NEW.request_hash IS OLD.request_hash
)
BEGIN
  SELECT RAISE(ABORT, 'A entrada não pode ser alterada, só desfeita uma vez');
END;
