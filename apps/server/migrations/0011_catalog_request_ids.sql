-- 0011: identificador do pedido no cadastro de produto e de combo (B-145). Como na venda (0006)
-- e na entrada (0010): client_id é gerado na tela e o mesmo no reenvio, para o cadastro não
-- ficar em dobro quando a resposta se perde. Aqui não há request_hash: o cadastro muda, e o
-- reenvio com outro conteúdo vale como mudança do que já entrou. Os de antes ficam sem (NULL).

ALTER TABLE products ADD COLUMN client_id TEXT
  CHECK (client_id IS NULL OR length(client_id) BETWEEN 8 AND 64);
CREATE UNIQUE INDEX products_client_id ON products (client_id) WHERE client_id IS NOT NULL;

ALTER TABLE promotions ADD COLUMN client_id TEXT
  CHECK (client_id IS NULL OR length(client_id) BETWEEN 8 AND 64);
CREATE UNIQUE INDEX promotions_client_id ON promotions (client_id) WHERE client_id IS NOT NULL;
