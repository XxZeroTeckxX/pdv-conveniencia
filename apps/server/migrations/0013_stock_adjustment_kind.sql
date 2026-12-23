-- 0013: o que foi cada acerto de estoque (D-057) e o índice das diferenças de custo (D-058).
-- kind diz quando o acerto não é sobra nem perda: opening é o estoque que a loja já tinha,
-- contado pela primeira vez; cost é o custo digitado depois da contagem; return é o lote da
-- unidade devolvida que não tinha para onde voltar. Vazio = baixa ou contagem comum, como antes.
ALTER TABLE stock_adjustments ADD COLUMN kind TEXT
  CHECK (kind IS NULL OR (kind IN ('opening', 'cost', 'return') AND reason = 'inventory'));

-- O acerto do vendido sem estoque conta no dia em que foi gravado, e pode ser desfeito noutro
-- dia: o relatório procura pela hora, sem ler as outras movimentações (B-188).
CREATE INDEX stock_movements_settlement ON stock_movements (at, cost_cents) WHERE type = 'settlement';
