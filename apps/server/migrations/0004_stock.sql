-- 0004: estoque (Fase 5, D-012, D-013, D-037): entradas de mercadoria, lotes, ajustes e
-- movimentações. O saldo é a soma das movimentações, que só se acrescentam.
-- Custo em centavos; quantidade em milésimos da unidade; datas de validade "AAAA-MM-DD".

-- Entrada de mercadoria: o cabeçalho. Cada linha vira um lote. Desfazer (D-037) não apaga:
-- grava movimentações inversas e marca a entrada; é a única mudança aceita.
CREATE TABLE stock_entries (
  id INTEGER PRIMARY KEY,
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 200),
  user_id INTEGER REFERENCES users (id),
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  reversed_at TEXT,
  reversed_by TEXT,
  CHECK ((reversed_at IS NULL) = (reversed_by IS NULL))
) STRICT;

CREATE TRIGGER stock_entries_only_reversal
BEFORE UPDATE ON stock_entries
WHEN NOT (
  OLD.reversed_at IS NULL AND NEW.reversed_at IS NOT NULL
  AND NEW.id = OLD.id AND NEW.note IS OLD.note AND NEW.user_id IS OLD.user_id
  AND NEW.actor = OLD.actor AND NEW.at = OLD.at
)
BEGIN
  SELECT RAISE(ABORT, 'A entrada não pode ser alterada, só desfeita uma vez');
END;

CREATE TRIGGER stock_entries_no_delete
BEFORE DELETE ON stock_entries
BEGIN
  SELECT RAISE(ABORT, 'A entrada não pode ser apagada');
END;

-- Ajuste de estoque: motivo obrigatório. Na contagem (inventory), guarda o que foi contado
-- e o saldo que havia.
CREATE TABLE stock_adjustments (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  reason TEXT NOT NULL CHECK (reason IN ('loss', 'breakage', 'expiry', 'inventory')),
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 200),
  counted_qty_milli INTEGER CHECK (counted_qty_milli IS NULL OR counted_qty_milli >= 0),
  previous_qty_milli INTEGER,
  user_id INTEGER REFERENCES users (id),
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  CHECK ((reason = 'inventory') = (counted_qty_milli IS NOT NULL))
) STRICT;

CREATE INDEX stock_adjustments_product ON stock_adjustments (product_id, id);

CREATE TRIGGER stock_adjustments_no_update
BEFORE UPDATE ON stock_adjustments
BEGIN
  SELECT RAISE(ABORT, 'O ajuste não pode ser alterado');
END;

CREATE TRIGGER stock_adjustments_no_delete
BEFORE DELETE ON stock_adjustments
BEGIN
  SELECT RAISE(ABORT, 'O ajuste não pode ser apagado');
END;

-- Lote: nasce de uma linha de entrada ou de uma contagem a mais (com o custo de referência).
-- Imutável: o que resta dele é a soma das movimentações do lote.
CREATE TABLE stock_lots (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  entry_id INTEGER REFERENCES stock_entries (id),
  adjustment_id INTEGER REFERENCES stock_adjustments (id),
  -- Como chegou (só para mostrar): o código lido, o tamanho da embalagem e quantas vieram.
  pack_code TEXT,
  pack_factor_milli INTEGER CHECK (pack_factor_milli IS NULL OR pack_factor_milli > 0),
  packs INTEGER CHECK (packs IS NULL OR packs > 0),
  expiry_date TEXT CHECK (
    expiry_date IS NULL OR (length(expiry_date) = 10 AND date(expiry_date) IS expiry_date)
  ),
  initial_qty_milli INTEGER NOT NULL CHECK (initial_qty_milli > 0),
  total_cost_cents INTEGER NOT NULL CHECK (total_cost_cents >= 0),
  created_at TEXT NOT NULL,
  CHECK ((entry_id IS NULL) <> (adjustment_id IS NULL))
) STRICT;

CREATE INDEX stock_lots_product ON stock_lots (product_id, expiry_date);
CREATE INDEX stock_lots_entry ON stock_lots (entry_id) WHERE entry_id IS NOT NULL;

CREATE TRIGGER stock_lots_no_update
BEFORE UPDATE ON stock_lots
BEGIN
  SELECT RAISE(ABORT, 'O lote não pode ser alterado');
END;

CREATE TRIGGER stock_lots_no_delete
BEFORE DELETE ON stock_lots
BEGIN
  SELECT RAISE(ABORT, 'O lote não pode ser apagado');
END;

-- Movimentação: quantidade e custo com sinal (+ entra, − sai). Lote vazio = saldo sem lote,
-- o negativo de uma venda sem estoque (D-013), que a próxima entrada regulariza.
-- Os tipos de venda e devolução já valem aqui para as fases 7 e 8 não reconstruírem a
-- tabela; o vínculo com o item de venda entra nelas.
CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  lot_id INTEGER REFERENCES stock_lots (id),
  type TEXT NOT NULL CHECK (
    type IN ('entry', 'entry_reversal', 'adjustment', 'settlement', 'sale', 'sale_reversal', 'return')
  ),
  qty_milli INTEGER NOT NULL CHECK (qty_milli <> 0),
  cost_cents INTEGER NOT NULL,
  entry_id INTEGER REFERENCES stock_entries (id),
  adjustment_id INTEGER REFERENCES stock_adjustments (id),
  user_id INTEGER REFERENCES users (id),
  actor TEXT NOT NULL,
  at TEXT NOT NULL,
  -- O custo anda junto com a quantidade (ou é zero).
  CHECK ((qty_milli > 0 AND cost_cents >= 0) OR (qty_milli < 0 AND cost_cents <= 0)),
  CHECK (type <> 'entry' OR (qty_milli > 0 AND lot_id IS NOT NULL AND entry_id IS NOT NULL)),
  CHECK (type <> 'entry_reversal' OR (qty_milli < 0 AND lot_id IS NOT NULL AND entry_id IS NOT NULL)),
  CHECK (type <> 'adjustment' OR adjustment_id IS NOT NULL),
  CHECK (type <> 'settlement' OR (entry_id IS NOT NULL) <> (adjustment_id IS NOT NULL)),
  -- Sem lote, só o negativo da venda e o que o desfaz.
  CHECK (lot_id IS NOT NULL OR type IN ('sale', 'settlement', 'adjustment', 'sale_reversal', 'return'))
) STRICT;

-- Cobre as somas de saldo por produto e por lote sem ler a tabela.
CREATE INDEX stock_movements_product_lot ON stock_movements (product_id, lot_id, qty_milli, cost_cents);
CREATE INDEX stock_movements_lot ON stock_movements (lot_id, type);
CREATE INDEX stock_movements_entry ON stock_movements (entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX stock_movements_adjustment ON stock_movements (adjustment_id) WHERE adjustment_id IS NOT NULL;

CREATE TRIGGER stock_movements_no_update
BEFORE UPDATE ON stock_movements
BEGIN
  SELECT RAISE(ABORT, 'A movimentação de estoque não pode ser alterada');
END;

CREATE TRIGGER stock_movements_no_delete
BEFORE DELETE ON stock_movements
BEGIN
  SELECT RAISE(ABORT, 'A movimentação de estoque não pode ser apagada');
END;

-- O custo de referência que uma entrada mudou (D-037) fica ligado a ela, para desfazer a
-- entrada devolver o valor anterior.
ALTER TABLE price_history ADD COLUMN entry_id INTEGER REFERENCES stock_entries (id);
