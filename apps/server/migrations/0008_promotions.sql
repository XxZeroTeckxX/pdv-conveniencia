-- 0008: ofertas (Fase 9, D-041; seções 6.2 e 8 da arquitetura). Hoje o tipo é o combo:
-- grupos de itens (quantidade e um ou mais produtos que servem) por um preço fechado, que
-- fica nos parâmetros do tipo (JSON conferido pelo esquema do domínio). A venda guarda qual
-- oferta aplicou, quantas vezes, com o nome como estava, e o desconto de cada item.

-- Oferta: não se apaga (desativa-se), porque as vendas apontam para ela.
CREATE TABLE promotions (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('combo')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  -- Nome sem acento e sem maiúsculas: dois combos não têm o mesmo nome.
  name_key TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  params TEXT NOT NULL CHECK (json_valid(params)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER promotions_no_delete
BEFORE DELETE ON promotions
BEGIN
  SELECT RAISE(ABORT, 'A oferta não pode ser apagada: desative-a');
END;

-- Grupos do combo, na ordem do cadastro. Mudar o combo troca os grupos; a venda já feita
-- guarda o que aplicou à parte.
CREATE TABLE promotion_groups (
  id INTEGER PRIMARY KEY,
  promotion_id INTEGER NOT NULL REFERENCES promotions (id),
  position INTEGER NOT NULL CHECK (position >= 1),
  qty_milli INTEGER NOT NULL CHECK (qty_milli > 0 AND qty_milli % 1000 = 0),
  UNIQUE (promotion_id, position)
) STRICT;

-- Produtos que servem para cada grupo ("qualquer um destes").
CREATE TABLE promotion_group_products (
  group_id INTEGER NOT NULL REFERENCES promotion_groups (id),
  product_id INTEGER NOT NULL REFERENCES products (id),
  PRIMARY KEY (group_id, product_id)
) STRICT;

CREATE INDEX promotion_group_products_product ON promotion_group_products (product_id);

-- O que a venda aplicou: a oferta, o nome como estava, quantas vezes e o desconto total.
CREATE TABLE sale_promotions (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales (id),
  promotion_id INTEGER NOT NULL REFERENCES promotions (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  times INTEGER NOT NULL CHECK (times > 0),
  discount_cents INTEGER NOT NULL CHECK (discount_cents > 0)
) STRICT;

CREATE INDEX sale_promotions_sale ON sale_promotions (sale_id);
CREATE INDEX sale_promotions_promotion ON sale_promotions (promotion_id);

-- Quanto do desconto ficou em cada item (rateio pelo preço cheio, D-041).
CREATE TABLE sale_promotion_items (
  id INTEGER PRIMARY KEY,
  sale_promotion_id INTEGER NOT NULL REFERENCES sale_promotions (id),
  sale_item_id INTEGER NOT NULL REFERENCES sale_items (id),
  qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
  discount_cents INTEGER NOT NULL CHECK (discount_cents >= 0),
  UNIQUE (sale_promotion_id, sale_item_id)
) STRICT;

CREATE INDEX sale_promotion_items_item ON sale_promotion_items (sale_item_id);

-- Só junto com a venda (a última gravada) e com os itens da mesma venda.
CREATE TRIGGER sale_promotions_with_sale
BEFORE INSERT ON sale_promotions
WHEN NEW.sale_id IS NOT (SELECT max(id) FROM sales)
BEGIN
  SELECT RAISE(ABORT, 'Oferta aplicada só entra junto com a venda');
END;

CREATE TRIGGER sale_promotion_items_same_sale
BEFORE INSERT ON sale_promotion_items
WHEN (SELECT sale_id FROM sale_items WHERE id = NEW.sale_item_id)
  IS NOT (SELECT sale_id FROM sale_promotions WHERE id = NEW.sale_promotion_id)
  OR (SELECT sale_id FROM sale_promotions WHERE id = NEW.sale_promotion_id)
  IS NOT (SELECT max(id) FROM sales)
BEGIN
  SELECT RAISE(ABORT, 'Item da oferta só entra junto com a venda, e da mesma venda');
END;

CREATE TRIGGER sale_promotions_no_update
BEFORE UPDATE ON sale_promotions
BEGIN
  SELECT RAISE(ABORT, 'A oferta aplicada não pode ser alterada');
END;

CREATE TRIGGER sale_promotions_no_delete
BEFORE DELETE ON sale_promotions
BEGIN
  SELECT RAISE(ABORT, 'A oferta aplicada não pode ser apagada');
END;

CREATE TRIGGER sale_promotion_items_no_update
BEFORE UPDATE ON sale_promotion_items
BEGIN
  SELECT RAISE(ABORT, 'O desconto do item não pode ser alterado');
END;

CREATE TRIGGER sale_promotion_items_no_delete
BEFORE DELETE ON sale_promotion_items
BEGIN
  SELECT RAISE(ABORT, 'O desconto do item não pode ser apagado');
END;
