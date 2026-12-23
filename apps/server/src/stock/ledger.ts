// Livro do estoque: gravar movimentações e ler saldos. O saldo é sempre
// a soma das movimentações; nada aqui guarda saldo em outro lugar.
import type { LotBalance, MovementType } from '@pdv/domain';
import type { Actor } from '../audit/audit.ts';
import type { Database } from '../db/connection.ts';

export interface MovementInput {
  productId: number;
  /** Vazio = saldo sem lote (o negativo de venda sem estoque). */
  lotId: number | null;
  type: MovementType;
  qtyMilli: number;
  costCents: number;
  entryId?: number | null;
  adjustmentId?: number | null;
  /** O item vendido que esta baixa atende. */
  saleItemId?: number | null;
  /** O item devolvido que esta volta ao estoque atende. */
  returnItemId?: number | null;
}

export function insertMovement(db: Database, input: MovementInput, actor: Actor, at: string): void {
  db.prepare(
    'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, entry_id, ' +
      'adjustment_id, sale_item_id, return_item_id, user_id, actor, at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    input.productId,
    input.lotId,
    input.type,
    input.qtyMilli,
    input.costCents,
    input.entryId ?? null,
    input.adjustmentId ?? null,
    input.saleItemId ?? null,
    input.returnItemId ?? null,
    actor.userId,
    actor.name,
    at,
  );
}

export interface ProductLedger {
  /** Lotes com saldo positivo, na ordem de entrada. */
  lots: LotBalance[];
  /** Saldo sem lote: zero ou negativo (venda sem estoque esperando regularização). */
  lotless: { qtyMilli: number; costCents: number };
  /** Soma de tudo: lotes + saldo sem lote. */
  totalQtyMilli: number;
}

interface LedgerRow {
  lot_id: number | null;
  expiry_date: string | null;
  qty: number;
  cost: number;
}

/**
 * Saldos de um produto, por lote e sem lote (usa o índice que cobre a soma). Se o produto
 * deixou de controlar validade, a dos lotes antigos não conta mais.
 */
export function productLedger(db: Database, productId: number): ProductLedger {
  const rows = db
    .prepare(
      'SELECT m.lot_id, CASE WHEN p.tracks_expiry = 1 THEN l.expiry_date END AS expiry_date, ' +
        'SUM(m.qty_milli) AS qty, SUM(m.cost_cents) AS cost ' +
        'FROM products p JOIN stock_movements m ON m.product_id = p.id ' +
        'LEFT JOIN stock_lots l ON l.id = m.lot_id ' +
        'WHERE p.id = ? GROUP BY m.lot_id ORDER BY m.lot_id',
    )
    .all(productId) as unknown as LedgerRow[];
  const lots: LotBalance[] = [];
  let lotless = { qtyMilli: 0, costCents: 0 };
  let total = 0;
  for (const row of rows) {
    total += row.qty;
    if (row.lot_id === null) {
      lotless = { qtyMilli: row.qty, costCents: row.cost };
    } else if (row.qty > 0) {
      lots.push({
        lotId: row.lot_id,
        expiryDate: row.expiry_date,
        qtyMilli: row.qty,
        costCents: row.cost,
      });
    }
  }
  return { lots, lotless, totalQtyMilli: total };
}
