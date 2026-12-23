// Garantias da migração 0007 no próprio banco.
import { describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = '2026-12-18T21:00:00.000Z';
const HASH = 'a'.repeat(64);

function setup(db: Database): { sessionId: number; productId: number } {
  const productId = Number(
    db
      .prepare(
        "INSERT INTO products (name, search_name, price_cents, created_at, updated_at) VALUES ('Água', 'agua', 300, ?, ?)",
      )
      .run(AT, AT).lastInsertRowid,
  );
  const sessionId = Number(
    db
      .prepare(
        "INSERT INTO cash_sessions (business_date, status, opened_at, opened_by, opening_float_cents) VALUES ('2026-12-18', 'open', ?, 'Ana', 0)",
      )
      .run(AT).lastInsertRowid,
  );
  return { sessionId, productId };
}

function sale(db: Database, sessionId: number, productId: number, clientId: string): number {
  const saleId = Number(
    db
      .prepare(
        'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, gross_cents, total_cents, cost_cents, change_cents, actor, at) ' +
          "VALUES (?, ?, ?, '2026-12-18', 600, 600, 200, 0, 'Ana', ?)",
      )
      .run(clientId, HASH, sessionId, AT).lastInsertRowid,
  );
  db.prepare(
    'INSERT INTO sale_items (sale_id, line_no, product_id, code, factor_milli, packs, qty_milli, description, unit_price_cents, gross_cents, net_cents, cost_cents) ' +
      "VALUES (?, 1, ?, NULL, 1000, 2, 2000, 'Água', 300, 600, 600, 200)",
  ).run(saleId, productId);
  db.prepare(
    "INSERT INTO sale_payments (sale_id, method, amount_cents, tendered_cents, change_cents, fee_bps, fee_cents) VALUES (?, 'cash', 600, 600, 0, 0, 0)",
  ).run(saleId);
  return saleId;
}

function itemOf(db: Database, saleId: number): number {
  return (db.prepare('SELECT id FROM sale_items WHERE sale_id = ?').get(saleId) as { id: number })
    .id;
}

function addReturn(
  db: Database,
  values: {
    saleId: number;
    sessionId: number;
    kind?: string;
    reason?: string;
    note?: string | null;
  },
): number {
  return Number(
    db
      .prepare(
        'INSERT INTO returns (sale_id, kind, reason, note, restock, cash_session_id, refund_cents, actor, at) ' +
          "VALUES (?, ?, ?, ?, 1, ?, 300, 'Ana', ?)",
      )
      .run(
        values.saleId,
        values.kind ?? 'return',
        values.reason ?? 'defective',
        values.note ?? null,
        values.sessionId,
        AT,
      ).lastInsertRowid,
  );
}

function cancel(db: Database, saleId: number, cancellationId: number): void {
  db.prepare(
    "UPDATE sales SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'Ana', cancellation_id = ? WHERE id = ?",
  ).run(AT, cancellationId, saleId);
}

describe('migração 0007: cancelamento e devolução', () => {
  it('um só cancelamento por venda, garantido pelo banco', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const saleId = sale(db, sessionId, productId, 'venda-0001');
    addReturn(db, { saleId, sessionId, kind: 'cancellation' });
    expect(() => addReturn(db, { saleId, sessionId, kind: 'cancellation' })).toThrow(/UNIQUE/);
    addReturn(db, { saleId, sessionId });
  });

  it('a venda só muda para cancelada, uma vez, ligada ao cancelamento dela', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const saleId = sale(db, sessionId, productId, 'venda-0001');
    const otherSale = sale(db, sessionId, productId, 'venda-0002');
    const partial = addReturn(db, { saleId, sessionId });
    const foreign = addReturn(db, { saleId: otherSale, sessionId, kind: 'cancellation' });
    expect(() => {
      cancel(db, saleId, partial);
    }).toThrow(/só pode ser cancelada/);
    expect(() => {
      cancel(db, saleId, foreign);
    }).toThrow(/só pode ser cancelada/);
    const cancellation = addReturn(db, { saleId, sessionId, kind: 'cancellation' });
    expect(() => {
      db.prepare(
        "UPDATE sales SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'Ana', cancellation_id = ?, total_cents = 1 WHERE id = ?",
      ).run(AT, cancellation, saleId);
    }).toThrow(/só pode ser cancelada/);
    cancel(db, saleId, cancellation);
    expect(() => {
      cancel(db, saleId, cancellation);
    }).toThrow(/só pode ser cancelada/);
    expect(() => {
      db.exec("UPDATE sales SET actor = 'Bia'");
    }).toThrow(/só pode ser cancelada/);
    expect(() => {
      db.exec('DELETE FROM sales');
    }).toThrow(/não pode ser apagada/);
  });

  it('venda cancelada não aceita nova devolução; venda nova não nasce cancelada', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const saleId = sale(db, sessionId, productId, 'venda-0001');
    cancel(db, saleId, addReturn(db, { saleId, sessionId, kind: 'cancellation' }));
    expect(() => addReturn(db, { saleId, sessionId })).toThrow(/já foi cancelada/);
    expect(() =>
      db
        .prepare(
          'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, status, gross_cents, total_cents, cost_cents, change_cents, actor, at) ' +
            "VALUES ('venda-0009', ?, ?, '2026-12-18', 'cancelled', 0, 0, 0, 0, 'Ana', ?)",
        )
        .run(HASH, sessionId, AT),
    ).toThrow(/entra concluída/);
  });

  it('reembolso só com o caixa aberto; "Outro" exige observação', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const saleId = sale(db, sessionId, productId, 'venda-0001');
    expect(() => addReturn(db, { saleId, sessionId, reason: 'other' })).toThrow(/CHECK/);
    addReturn(db, { saleId, sessionId, reason: 'other', note: 'cliente pediu' });
    expect(() => addReturn(db, { saleId, sessionId, reason: 'sumiu' })).toThrow(/CHECK/);
    db.prepare(
      `UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by = 'Ana',
         cash_count = '{}', counted_cash_cents = 0, expected_cash_cents = 0,
         left_in_drawer_cents = 0, pix_total_cents = 0, debit_total_cents = 0,
         credit_total_cents = 0`,
    ).run(AT);
    expect(() => addReturn(db, { saleId, sessionId })).toThrow(/caixa aberto/);
  });

  it('itens e reembolsos só junto com a última devolução, e da mesma venda', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const saleId = sale(db, sessionId, productId, 'venda-0001');
    const otherSale = sale(db, sessionId, productId, 'venda-0002');
    const first = addReturn(db, { saleId, sessionId });
    const item = db.prepare(
      'INSERT INTO return_items (return_id, sale_item_id, qty_milli, restocked_qty_milli, refund_cents, cost_cents, restocked_cost_cents) VALUES (?, ?, ?, ?, 300, 100, 100)',
    );
    const refund = db.prepare(
      'INSERT INTO return_refunds (return_id, method, amount_cents) VALUES (?, ?, ?)',
    );
    expect(() => item.run(first, itemOf(db, otherSale), 1000, 1000)).toThrow(/mesma venda/);
    expect(() => item.run(first, itemOf(db, saleId), 1000, 1001)).toThrow(/CHECK/);
    item.run(first, itemOf(db, saleId), 1000, 1000);
    refund.run(first, 'cash', 300);
    expect(() => refund.run(first, 'cash', 1)).toThrow(/UNIQUE/);
    expect(() => refund.run(first, 'pix', 0)).toThrow(/CHECK/);
    addReturn(db, { saleId, sessionId });
    expect(() => item.run(first, itemOf(db, saleId), 1000, 0)).toThrow(/junto com a devolução/);
    expect(() => refund.run(first, 'pix', 100)).toThrow(/junto com a devolução/);
  });

  it('devolução, item devolvido e reembolso não se alteram nem se apagam', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const saleId = sale(db, sessionId, productId, 'venda-0001');
    const returnId = addReturn(db, { saleId, sessionId });
    const itemId = Number(
      db
        .prepare(
          'INSERT INTO return_items (return_id, sale_item_id, qty_milli, restocked_qty_milli, refund_cents, cost_cents, restocked_cost_cents) VALUES (?, ?, 1000, 1000, 300, 100, 100)',
        )
        .run(returnId, itemOf(db, saleId)).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO return_refunds (return_id, method, amount_cents) VALUES (?, 'cash', 300)",
    ).run(returnId);
    db.prepare(
      "INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, return_item_id, actor, at) VALUES (?, NULL, 'return', 1000, 100, ?, 'Ana', ?)",
    ).run(productId, itemId, AT);
    for (const [sql, message] of [
      ['UPDATE returns SET refund_cents = 0', /não pode ser alterado/],
      ['DELETE FROM returns', /não pode ser apagado/],
      ['UPDATE return_items SET refund_cents = 0', /não pode ser alterado/],
      ['DELETE FROM return_items', /não pode ser apagado/],
      ['UPDATE return_refunds SET amount_cents = 1', /não pode ser alterado/],
      ['DELETE FROM return_refunds', /não pode ser apagado/],
    ] as const) {
      expect(() => {
        db.exec(sql);
      }, sql).toThrow(message);
    }
    expect(() => {
      db.prepare(
        "INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, return_item_id, actor, at) VALUES (?, NULL, 'return', 1000, 100, 99, 'Ana', ?)",
      ).run(productId, AT);
    }).toThrow(/FOREIGN KEY/);
  });
});
