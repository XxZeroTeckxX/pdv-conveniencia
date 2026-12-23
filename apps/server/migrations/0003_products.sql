-- 0003: categorias, produtos, códigos e histórico de preço (Fase 4, D-011, D-022, D-036).
-- Dinheiro em centavos; custo de referência em centésimos de centavo (4 casas);
-- quantidades e fatores em milésimos da unidade.

-- Categorias. Nome único sem diferenciar maiúsculas nem acentos: `name_key` é o nome
-- sem acento e minúsculo. Ninguém apaga: desativar é `active = 0`.
CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  name_key TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER categories_no_delete
BEFORE DELETE ON categories
BEGIN
  SELECT RAISE(ABORT, 'Categoria não pode ser apagada: desative-a');
END;

-- Lista sugerida (D-036): dá para renomear e desativar.
INSERT INTO categories (name, name_key, created_at, updated_at)
VALUES
  ('Bebidas', 'bebidas', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Cervejas', 'cervejas', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Refrigerantes e sucos', 'refrigerantes e sucos', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Água', 'agua', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Doces e chocolates', 'doces e chocolates', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Salgadinhos', 'salgadinhos', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Padaria e lanches', 'padaria e lanches', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Cigarros', 'cigarros', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Mercearia', 'mercearia', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Higiene e limpeza', 'higiene e limpeza', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Outros', 'outros', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- Produtos. Vendidos por unidade inteira (unidade "UN"; o formato em milésimos já aceita
-- fração, D-024). `search_name` é o nome sem acento e minúsculo, para a busca.
-- Ninguém apaga: as vendas apontam para o produto. Sair de linha é `active = 0`.
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  search_name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories (id),
  unit TEXT NOT NULL DEFAULT 'UN' CHECK (unit IN ('UN')),
  price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 1 AND 10000000),
  -- Custo de referência unitário (D-013, seção 6.1): centésimos de centavo.
  ref_cost INTEGER NOT NULL DEFAULT 0 CHECK (ref_cost BETWEEN 0 AND 1000000000),
  min_stock_milli INTEGER NOT NULL DEFAULT 0 CHECK (min_stock_milli BETWEEN 0 AND 1000000000),
  tracks_expiry INTEGER NOT NULL DEFAULT 0 CHECK (tracks_expiry IN (0, 1)),
  -- Vazio = o alerta padrão das configurações (D-012).
  expiry_alert_days INTEGER CHECK (expiry_alert_days IS NULL OR expiry_alert_days BETWEEN 1 AND 365),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX products_search ON products (search_name);
CREATE INDEX products_category ON products (category_id);

CREATE TRIGGER products_no_delete
BEFORE DELETE ON products
BEGIN
  SELECT RAISE(ABORT, 'Produto não pode ser apagado: desative-o');
END;

-- Códigos do produto: código de barras ou código interno (D-011, D-036), únicos entre
-- todos os produtos, ativos ou não. `factor_milli` é a embalagem (unidade = 1000,
-- fardo de 12 = 12000); `own_price_cents` é o preço próprio da embalagem, só para fator
-- maior que 1 (vazio = fator × preço da unidade, D-022). Um código pode ser retirado do
-- produto (a venda guarda o código e o fator usados), e a auditoria registra.
CREATE TABLE product_codes (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  code TEXT NOT NULL UNIQUE CHECK (length(code) BETWEEN 1 AND 20 AND code = upper(code)),
  kind TEXT NOT NULL CHECK (kind IN ('barcode', 'internal')),
  factor_milli INTEGER NOT NULL DEFAULT 1000
    CHECK (factor_milli BETWEEN 1000 AND 1000000 AND factor_milli % 1000 = 0),
  label TEXT CHECK (label IS NULL OR length(label) BETWEEN 1 AND 30),
  own_price_cents INTEGER
    CHECK (own_price_cents IS NULL OR (own_price_cents BETWEEN 1 AND 10000000 AND factor_milli > 1000)),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX product_codes_product ON product_codes (product_id);

-- Histórico de preço: cada mudança de preço, custo ou preço da embalagem, com quem e
-- quando. Só inserção: o próprio banco recusa alterar ou apagar.
CREATE TABLE price_history (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  field TEXT NOT NULL CHECK (field IN ('price', 'cost', 'pack_price')),
  -- Só para `pack_price`: o código da embalagem.
  code TEXT CHECK ((field = 'pack_price') = (code IS NOT NULL)),
  -- Vazio = não havia (produto novo, embalagem sem preço próprio).
  old_value INTEGER,
  new_value INTEGER,
  user_id INTEGER REFERENCES users (id),
  actor TEXT NOT NULL,
  at TEXT NOT NULL
) STRICT;

CREATE INDEX price_history_product ON price_history (product_id, id);

CREATE TRIGGER price_history_no_update
BEFORE UPDATE ON price_history
BEGIN
  SELECT RAISE(ABORT, 'O histórico de preço não pode ser alterado');
END;

CREATE TRIGGER price_history_no_delete
BEFORE DELETE ON price_history
BEGIN
  SELECT RAISE(ABORT, 'O histórico de preço não pode ser apagado');
END;
