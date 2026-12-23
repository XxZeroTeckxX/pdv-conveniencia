// Garantias da migração 0004 no próprio banco.
import { describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = '2026-12-20T12:00:00.000Z';

function setup(db: Database): { productId: number; entryId: number; lotId: number } {
  const productId = Number(
    db
      .prepare(
        "INSERT INTO products (name, search_name, price_cents, created_at, updated_at) VALUES ('Água', 'agua', 300, ?, ?)",
      )
      .run(AT, AT).lastInsertRowid,
  );
  const entryId = Number(
    db.prepare("INSERT INTO stock_entries (actor, at) VALUES ('Ana', ?)").run(AT).lastInsertRowid,
  );
  const lotId = Number(
    db
      .prepare(
        'INSERT INTO stock_lots (product_id, entry_id, expiry_date, initial_qty_milli, total_cost_cents, created_at) VALUES (?, ?, ?, 12000, 1200, ?)',
      )
      .run(productId, entryId, '2027-01-31', AT).lastInsertRowid,
  );
  db.prepare(
    "INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, entry_id, actor, at) VALUES (?, ?, 'entry', 12000, 1200, ?, 'Ana', ?)",
  ).run(productId, lotId, entryId, AT);
  return { productId, entryId, lotId };
}

function movement(
  db: Database,
  values: {
    productId: number;
    lotId?: number | null;
    type: string;
    qty: number;
    cost: number;
    entryId?: number | null;
    adjustmentId?: number | null;
  },
): void {
  db.prepare(
    'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, entry_id, adjustment_id, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    values.productId,
    values.lotId ?? null,
    values.type,
    values.qty,
    values.cost,
    values.entryId ?? null,
    values.adjustmentId ?? null,
    'Ana',
    AT,
  );
}

describe('migração 0004: estoque', () => {
  it('movimentação, lote e ajuste não podem ser alterados nem apagados', () => {
    const { db } = freshAppDatabase();
    const { productId } = setup(db);
    db.prepare(
      "INSERT INTO stock_adjustments (product_id, reason, actor, at) VALUES (?, 'loss', 'Ana', ?)",
    ).run(productId, AT);

    for (const [sql, message] of [
      ['UPDATE stock_movements SET qty_milli = 1', /movimentação de estoque não pode ser alterada/],
      ['DELETE FROM stock_movements', /movimentação de estoque não pode ser apagada/],
      ['UPDATE stock_lots SET total_cost_cents = 1', /lote não pode ser alterado/],
      ['DELETE FROM stock_lots', /lote não pode ser apagado/],
      ["UPDATE stock_adjustments SET reason = 'breakage'", /ajuste não pode ser alterado/],
      ['DELETE FROM stock_adjustments', /ajuste não pode ser apagado/],
      ['DELETE FROM stock_entries', /entrada não pode ser apagada/],
    ] as const) {
      expect(() => {
        db.exec(sql);
      }, sql).toThrow(message);
    }
  });

  it('a entrada só muda uma vez: quando é desfeita', () => {
    const { db } = freshAppDatabase();
    const { entryId } = setup(db);
    expect(() => {
      db.exec("UPDATE stock_entries SET note = 'outra'");
    }).toThrow(/só desfeita uma vez/);
    db.prepare("UPDATE stock_entries SET reversed_at = ?, reversed_by = 'Ana' WHERE id = ?").run(
      AT,
      entryId,
    );
    expect(() => {
      db.exec("UPDATE stock_entries SET reversed_by = 'Bia'");
    }).toThrow(/só desfeita uma vez/);
  });

  it('ajuste exige motivo válido; contagem exige o que foi contado', () => {
    const { db } = freshAppDatabase();
    const { productId } = setup(db);
    const insert = db.prepare(
      'INSERT INTO stock_adjustments (product_id, reason, counted_qty_milli, actor, at) VALUES (?, ?, ?, ?, ?)',
    );
    expect(() => insert.run(productId, null, null, 'Ana', AT)).toThrow(/NOT NULL/);
    expect(() => insert.run(productId, 'sumiu', null, 'Ana', AT)).toThrow(/CHECK/);
    expect(() => insert.run(productId, 'inventory', null, 'Ana', AT)).toThrow(/CHECK/);
    expect(() => insert.run(productId, 'loss', 5000, 'Ana', AT)).toThrow(/CHECK/);
    insert.run(productId, 'inventory', 5000, 'Ana', AT);
  });

  it('quantidade e custo andam juntos; tipos e vínculos conferidos', () => {
    const { db } = freshAppDatabase();
    const { productId, lotId, entryId } = setup(db);
    const bad: Parameters<typeof movement>[1][] = [
      { productId, lotId, type: 'sale', qty: 0, cost: 0 },
      { productId, lotId, type: 'sale', qty: -1000, cost: 100 },
      { productId, lotId, type: 'sale', qty: 1000, cost: -100 },
      { productId, lotId, type: 'roubo', qty: -1000, cost: -100 },
      { productId, lotId, type: 'entry', qty: 1000, cost: 100 }, // entrada sem a entrada
      { productId, lotId: null, type: 'entry', qty: 1000, cost: 100, entryId },
      { productId, lotId, type: 'entry_reversal', qty: 1000, cost: 100, entryId },
      { productId, lotId, type: 'adjustment', qty: -1000, cost: -100 }, // sem o ajuste
      { productId, lotId, type: 'settlement', qty: -1000, cost: -100 }, // sem a origem
      { productId, lotId: null, type: 'entry_reversal', qty: -1000, cost: -100, entryId },
    ];
    for (const values of bad) {
      expect(() => {
        movement(db, values);
      }, JSON.stringify(values)).toThrow(/CHECK/);
    }
    // Venda sem estoque: negativo sem lote.
    movement(db, { productId, lotId: null, type: 'sale', qty: -2000, cost: -700 });
    movement(db, { productId, lotId, type: 'settlement', qty: -2000, cost: -200, entryId });
    movement(db, { productId, lotId: null, type: 'settlement', qty: 2000, cost: 700, entryId });
    const balance = db
      .prepare(
        'SELECT SUM(qty_milli) AS qty, SUM(cost_cents) AS cost FROM stock_movements WHERE product_id = ?',
      )
      .get(productId);
    expect(balance).toEqual({ qty: 10_000, cost: 1000 });
  });

  it('validade só como data real; lote nasce de entrada ou de ajuste, nunca dos dois', () => {
    const { db } = freshAppDatabase();
    const { productId, entryId } = setup(db);
    const insert = db.prepare(
      'INSERT INTO stock_lots (product_id, entry_id, adjustment_id, expiry_date, initial_qty_milli, total_cost_cents, created_at) VALUES (?, ?, ?, ?, 1000, 100, ?)',
    );
    for (const date of ['2027-02-30', '31/01/2027', '2027-1-31']) {
      expect(() => insert.run(productId, entryId, null, date, AT), date).toThrow(/CHECK/);
    }
    expect(() => insert.run(productId, null, null, null, AT)).toThrow(/CHECK/);
    insert.run(productId, entryId, null, '2028-02-29', AT);
  });

  it('o histórico de preço ganha o vínculo com a entrada', () => {
    const { db } = freshAppDatabase();
    const { productId, entryId } = setup(db);
    db.prepare(
      "INSERT INTO price_history (product_id, field, old_value, new_value, actor, at, entry_id) VALUES (?, 'cost', 0, 1000, 'Ana', ?, ?)",
    ).run(productId, AT, entryId);
    expect(db.prepare('SELECT entry_id FROM price_history').get()).toEqual({ entry_id: entryId });
  });
});
