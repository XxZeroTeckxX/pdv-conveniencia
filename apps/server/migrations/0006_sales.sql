-- 0006: venda (Fase 7, D-039, seções 4.1, 6.2 e 7 da arquitetura): a venda, os itens com
-- preço e custo congelados e os pagamentos com a taxa congelada. Venda finalizada nunca é
-- apagada nem alterada; o cancelamento (Fase 8) troca o gatilho de alteração da venda.
-- Dinheiro em centavos; quantidade em milésimos da unidade.

-- O id é também o número da venda no comprovante (venda não se apaga, então não se repete).
-- client_id: o identificador gerado no caixa, para o reenvio não gravar de novo (seção 4.1);
-- request_hash: o SHA-256 do pedido, para recusar o mesmo identificador com outro conteúdo.
CREATE TABLE sales (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE CHECK (length(client_id) BETWEEN 8 AND 64),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  cash_session_id INTEGER NOT NULL REFERENCES cash_sessions (id),
  business_date TEXT NOT NULL CHECK (
    length(business_date) = 10 AND date(business_date) IS business_date
  ),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'cancelled')),
  gross_cents INTEGER NOT NULL CHECK (gross_cents >= 0),
  -- Desconto dos combos (Fase 9).
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents BETWEEN 0 AND gross_cents),
  total_cents INTEGER NOT NULL CHECK (total_cents = gross_cents - discount_cents),
  cost_cents INTEGER NOT NULL CHECK (cost_cents >= 0),
  change_cents INTEGER NOT NULL CHECK (change_cents >= 0),
  user_id INTEGER REFERENCES users (id),
  actor TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;

CREATE INDEX sales_session ON sales (cash_session_id, id);
CREATE INDEX sales_business_date ON sales (business_date, id);

-- Venda só com o caixa aberto e na data dele.
CREATE TRIGGER sales_open_session
BEFORE INSERT ON sales
WHEN NOT EXISTS (
  SELECT 1 FROM cash_sessions
  WHERE id = NEW.cash_session_id AND status = 'open' AND business_date = NEW.business_date
)
BEGIN
  SELECT RAISE(ABORT, 'Venda só com o caixa aberto, na data do caixa');
END;

CREATE TRIGGER sales_no_update
BEFORE UPDATE ON sales
BEGIN
  SELECT RAISE(ABORT, 'A venda não pode ser alterada');
END;

CREATE TRIGGER sales_no_delete
BEFORE DELETE ON sales
BEGIN
  SELECT RAISE(ABORT, 'A venda não pode ser apagada');
END;

-- Item: o produto, o código e a embalagem usados (o código pode sair do produto depois,
-- D-036), a descrição como estava, o preço da embalagem e o custo congelados.
CREATE TABLE sale_items (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales (id),
  line_no INTEGER NOT NULL CHECK (line_no >= 1),
  product_id INTEGER NOT NULL REFERENCES products (id),
  code TEXT,
  factor_milli INTEGER NOT NULL CHECK (factor_milli > 0),
  packs INTEGER NOT NULL CHECK (packs > 0),
  qty_milli INTEGER NOT NULL CHECK (qty_milli = factor_milli * packs),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 120),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  gross_cents INTEGER NOT NULL CHECK (gross_cents = unit_price_cents * packs),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents BETWEEN 0 AND gross_cents),
  net_cents INTEGER NOT NULL CHECK (net_cents = gross_cents - discount_cents),
  cost_cents INTEGER NOT NULL CHECK (cost_cents >= 0),
  UNIQUE (sale_id, line_no)
) STRICT;

CREATE INDEX sale_items_product ON sale_items (product_id, sale_id);

-- Pagamento: o valor que fica na venda, o entregue e o troco (só no dinheiro) e a taxa da
-- forma congelada (D-009).
CREATE TABLE sale_payments (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales (id),
  method TEXT NOT NULL CHECK (method IN ('cash', 'pix', 'debit', 'credit')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  tendered_cents INTEGER NOT NULL,
  change_cents INTEGER NOT NULL CHECK (change_cents >= 0),
  fee_bps INTEGER NOT NULL CHECK (fee_bps BETWEEN 0 AND 10000),
  fee_cents INTEGER NOT NULL CHECK (fee_cents BETWEEN 0 AND amount_cents),
  CHECK (tendered_cents = amount_cents + change_cents),
  CHECK (method = 'cash' OR change_cents = 0)
) STRICT;

CREATE INDEX sale_payments_sale ON sale_payments (sale_id);

-- Itens e pagamentos só entram junto com a venda: só na última gravada.
CREATE TRIGGER sale_items_with_sale
BEFORE INSERT ON sale_items
WHEN NEW.sale_id IS NOT (SELECT max(id) FROM sales)
BEGIN
  SELECT RAISE(ABORT, 'Item só entra junto com a venda');
END;

CREATE TRIGGER sale_payments_with_sale
BEFORE INSERT ON sale_payments
WHEN NEW.sale_id IS NOT (SELECT max(id) FROM sales)
BEGIN
  SELECT RAISE(ABORT, 'Pagamento só entra junto com a venda');
END;

CREATE TRIGGER sale_items_no_update
BEFORE UPDATE ON sale_items
BEGIN
  SELECT RAISE(ABORT, 'O item vendido não pode ser alterado');
END;

CREATE TRIGGER sale_items_no_delete
BEFORE DELETE ON sale_items
BEGIN
  SELECT RAISE(ABORT, 'O item vendido não pode ser apagado');
END;

CREATE TRIGGER sale_payments_no_update
BEFORE UPDATE ON sale_payments
BEGIN
  SELECT RAISE(ABORT, 'O pagamento não pode ser alterado');
END;

CREATE TRIGGER sale_payments_no_delete
BEFORE DELETE ON sale_payments
BEGIN
  SELECT RAISE(ABORT, 'O pagamento não pode ser apagado');
END;

-- A baixa de estoque da venda fica ligada ao item (o cancelamento da Fase 8 devolve ao
-- lote de origem por ela).
ALTER TABLE stock_movements ADD COLUMN sale_item_id INTEGER REFERENCES sale_items (id);

CREATE INDEX stock_movements_sale_item ON stock_movements (sale_item_id)
WHERE sale_item_id IS NOT NULL;
