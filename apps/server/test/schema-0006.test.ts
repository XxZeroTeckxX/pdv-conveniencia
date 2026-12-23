// Garantias da migração 0006 no próprio banco.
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

function insertSale(
  db: Database,
  values: { sessionId: number; clientId?: string; businessDate?: string; total?: number },
): number {
  const total = values.total ?? 300;
  return Number(
    db
      .prepare(
        'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, gross_cents, total_cents, cost_cents, change_cents, actor, at) ' +
          "VALUES (?, ?, ?, ?, ?, ?, 100, 0, 'Ana', ?)",
      )
      .run(
        values.clientId ?? 'venda-0001',
        HASH,
        values.sessionId,
        values.businessDate ?? '2026-12-18',
        total,
        total,
        AT,
      ).lastInsertRowid,
  );
}

function insertItem(db: Database, saleId: number, productId: number, lineNo = 1): void {
  db.prepare(
    'INSERT INTO sale_items (sale_id, line_no, product_id, code, factor_milli, packs, qty_milli, description, unit_price_cents, gross_cents, net_cents, cost_cents) ' +
      "VALUES (?, ?, ?, 'AGUA', 1000, 1, 1000, 'Água', 300, 300, 300, 100)",
  ).run(saleId, lineNo, productId);
}

function insertPayment(
  db: Database,
  saleId: number,
  method = 'cash',
  amounts: { amount: number; tendered: number; change: number } = {
    amount: 300,
    tendered: 500,
    change: 200,
  },
): void {
  db.prepare(
    'INSERT INTO sale_payments (sale_id, method, amount_cents, tendered_cents, change_cents, fee_bps, fee_cents) VALUES (?, ?, ?, ?, ?, 0, 0)',
  ).run(saleId, method, amounts.amount, amounts.tendered, amounts.change);
}

describe('migração 0006: venda', () => {
  it('venda só com o caixa aberto e na data dele', () => {
    const { db } = freshAppDatabase();
    const { sessionId } = setup(db);
    expect(() => insertSale(db, { sessionId, businessDate: '2026-12-19' })).toThrow(/caixa aberto/);
    insertSale(db, { sessionId });
    db.prepare(
      `UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by = 'Ana',
         cash_count = '{}', counted_cash_cents = 0, expected_cash_cents = 0,
         left_in_drawer_cents = 0, pix_total_cents = 0, debit_total_cents = 0,
         credit_total_cents = 0`,
    ).run(AT);
    expect(() => insertSale(db, { sessionId, clientId: 'venda-0002' })).toThrow(/caixa aberto/);
  });

  it('o identificador do caixa não se repete', () => {
    const { db } = freshAppDatabase();
    const { sessionId } = setup(db);
    insertSale(db, { sessionId });
    expect(() => insertSale(db, { sessionId })).toThrow(/UNIQUE/);
  });

  it('total, item e pagamento conferem as contas', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    expect(() =>
      db
        .prepare(
          'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, gross_cents, total_cents, cost_cents, change_cents, actor, at) ' +
            "VALUES ('venda-0009', ?, ?, '2026-12-18', 300, 200, 0, 0, 'Ana', ?)",
        )
        .run(HASH, sessionId, AT),
    ).toThrow(/CHECK/);
    const saleId = insertSale(db, { sessionId });
    expect(() => {
      db.prepare(
        'INSERT INTO sale_items (sale_id, line_no, product_id, factor_milli, packs, qty_milli, description, unit_price_cents, gross_cents, net_cents, cost_cents) ' +
          "VALUES (?, 1, ?, 12000, 2, 12000, 'Água', 300, 600, 600, 0)",
      ).run(saleId, productId);
    }).toThrow(/CHECK/);
    expect(() => {
      insertPayment(db, saleId, 'pix', { amount: 300, tendered: 500, change: 200 });
    }).toThrow(/CHECK/);
    expect(() => {
      insertPayment(db, saleId, 'cash', { amount: 300, tendered: 400, change: 200 });
    }).toThrow(/CHECK/);
    insertItem(db, saleId, productId);
    insertPayment(db, saleId);
  });

  it('itens e pagamentos só entram junto com a última venda', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const first = insertSale(db, { sessionId });
    insertSale(db, { sessionId, clientId: 'venda-0002' });
    expect(() => {
      insertItem(db, first, productId);
    }).toThrow(/junto com a venda/);
    expect(() => {
      insertPayment(db, first);
    }).toThrow(/junto com a venda/);
  });

  it('venda, item e pagamento não se alteram nem se apagam', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const saleId = insertSale(db, { sessionId });
    insertItem(db, saleId, productId);
    insertPayment(db, saleId);
    for (const [sql, message] of [
      // Desde a 0007, o gatilho só aceita o cancelamento ligado ao registro dele.
      ["UPDATE sales SET status = 'cancelled'", /venda só pode ser cancelada/],
      ['DELETE FROM sales', /venda não pode ser apagada/],
      ['UPDATE sale_items SET cost_cents = 0', /item vendido não pode ser alterado/],
      ['DELETE FROM sale_items', /item vendido não pode ser apagado/],
      ['UPDATE sale_payments SET fee_bps = 1', /pagamento não pode ser alterado/],
      ['DELETE FROM sale_payments', /pagamento não pode ser apagado/],
    ] as const) {
      expect(() => {
        db.exec(sql);
      }, sql).toThrow(message);
    }
  });

  it('a baixa de estoque fica ligada ao item vendido', () => {
    const { db } = freshAppDatabase();
    const { sessionId, productId } = setup(db);
    const saleId = insertSale(db, { sessionId });
    insertItem(db, saleId, productId);
    db.prepare(
      "INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, sale_item_id, actor, at) VALUES (?, NULL, 'sale', -1000, -100, 1, 'Ana', ?)",
    ).run(productId, AT);
    expect(() => {
      db.prepare(
        "INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, sale_item_id, actor, at) VALUES (?, NULL, 'sale', -1000, -100, 99, 'Ana', ?)",
      ).run(productId, AT);
    }).toThrow(/FOREIGN KEY/);
  });
});
