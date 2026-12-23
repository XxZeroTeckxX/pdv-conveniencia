// Metas P5 e P6, com 3 anos de dados: 10 mil produtos, cerca de
// 1.095 caixas, 300 mil vendas, 1 milhão de itens e as baixas de estoque de cada item, uma
// devolução e uma perda por dia. Os dados se montam uma vez (cerca de 75 s) para as duas.
// - P5: finalizar a venda, com a transação completa, em até 100 ms no p95.
// - P6: o relatório de lucro de um mês em até 0,5 s e o de um ano em até 2 s.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { searchKey } from '@pdv/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { cashSummary } from '../src/cash/summary.ts';
import { openCash } from '../src/cash/sessions.ts';
import { inTransaction, type Database } from '../src/db/connection.ts';
import { profitReport } from '../src/reports/profit.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { openAppDatabase } from '../src/db/open-app-database.ts';
import { testConfig } from './helpers/test-config.ts';

const PRODUCTS = 10_000;
const DAYS = 1095;
const SALES_PER_DAY = 274;
const P5_LIMIT_MS = 100;
const P6_MONTH_LIMIT_MS = 500;
const P6_YEAR_LIMIT_MS = 2000;
const SAMPLES = 100;

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

function isoDate(dayOffset: number): string {
  return new Date(Date.UTC(2024, 0, 1 + dayOffset)).toISOString().slice(0, 10);
}

interface Built {
  db: Database;
  dir: string;
  sales: number;
  items: number;
  seconds: number;
}

/**
 * Banco montado uma vez para os dois testes: fora do auxiliar `freshAppDatabase`, que
 * fecha o banco e apaga a pasta depois de cada teste.
 */
function buildThreeYears(): Built {
  const dir = mkdtempSync(join(tmpdir(), 'pdv-perf-'));
  const { db } = openAppDatabase(testConfig(dir), '0.4.0');
  const at = '2026-12-20T12:00:00.000Z';
  const hash = 'f'.repeat(64);
  const started = performance.now();
  let sales = 0;
  let items = 0;
  inTransaction(db, () => {
    const entryId = Number(
      db.prepare("INSERT INTO stock_entries (actor, at) VALUES ('teste', ?)").run(at)
        .lastInsertRowid,
    );
    const insertProduct = db.prepare(
      'INSERT INTO products (name, search_name, category_id, price_cents, ref_cost, created_at, updated_at) VALUES (?, ?, ?, 500, 30000, ?, ?)',
    );
    const insertCode = db.prepare(
      "INSERT INTO product_codes (product_id, code, kind, factor_milli, created_at) VALUES (?, ?, 'internal', 1000, ?)",
    );
    const insertLot = db.prepare(
      'INSERT INTO stock_lots (product_id, entry_id, expiry_date, initial_qty_milli, total_cost_cents, created_at) ' +
        "VALUES (?, ?, '2030-01-01', 10000000, 3000000, ?)",
    );
    const insertMovement = db.prepare(
      'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, entry_id, sale_item_id, actor, at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 'teste', ?)",
    );
    for (let i = 1; i <= PRODUCTS; i += 1) {
      const name = `Produto de teste ${String(i)}`;
      insertProduct.run(name, searchKey(name), (i % 11) + 1, at, at);
      insertCode.run(i, `P${String(i)}`, at);
      insertLot.run(i, entryId, at);
      insertMovement.run(i, i, 'entry', 10_000_000, 3_000_000, entryId, null, at);
    }

    const openSession = db.prepare(
      "INSERT INTO cash_sessions (business_date, status, opened_at, opened_by, opening_float_cents) VALUES (?, 'open', ?, 'teste', 10000)",
    );
    const closeSession = db.prepare(
      "UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by = 'teste', cash_count = '{}', " +
        'counted_cash_cents = 0, expected_cash_cents = 0, left_in_drawer_cents = 0, pix_total_cents = 0, ' +
        'debit_total_cents = 0, credit_total_cents = 0 WHERE id = ?',
    );
    const insertSale = db.prepare(
      'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, gross_cents, total_cents, cost_cents, change_cents, actor, at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'teste', ?)",
    );
    const insertItem = db.prepare(
      'INSERT INTO sale_items (sale_id, line_no, product_id, code, factor_milli, packs, qty_milli, description, unit_price_cents, gross_cents, net_cents, cost_cents) ' +
        "VALUES (?, ?, ?, NULL, 1000, 1, 1000, 'Produto', 500, 500, 500, 300)",
    );
    const insertPayment = db.prepare(
      'INSERT INTO sale_payments (sale_id, method, amount_cents, tendered_cents, change_cents, fee_bps, fee_cents) VALUES (?, ?, ?, ?, 0, 150, ?)',
    );
    // Uma devolução e uma perda por dia, para o lucro ler de tudo.
    const insertReturn = db.prepare(
      'INSERT INTO returns (sale_id, kind, reason, restock, cash_session_id, refund_cents, actor, at) ' +
        "VALUES (?, 'return', 'customer_gave_up', 1, ?, 500, 'teste', ?)",
    );
    const insertReturnItem = db.prepare(
      'INSERT INTO return_items (return_id, sale_item_id, qty_milli, restocked_qty_milli, refund_cents, cost_cents, restocked_cost_cents) ' +
        'VALUES (?, ?, 1000, 1000, 500, 300, 300)',
    );
    const insertRefund = db.prepare(
      "INSERT INTO return_refunds (return_id, method, amount_cents) VALUES (?, 'cash', 500)",
    );
    const insertReturnMovement = db.prepare(
      'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, return_item_id, actor, at) ' +
        "VALUES (?, ?, 'return', 1000, 300, ?, 'teste', ?)",
    );
    const insertAdjustment = db.prepare(
      "INSERT INTO stock_adjustments (product_id, reason, actor, at) VALUES (?, 'loss', 'teste', ?)",
    );
    const insertAdjustmentMovement = db.prepare(
      'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, adjustment_id, actor, at) ' +
        "VALUES (?, ?, 'adjustment', -1000, -300, ?, 'teste', ?)",
    );
    const methods = ['cash', 'pix', 'debit', 'credit'] as const;
    for (let day = 0; day < DAYS; day += 1) {
      const date = isoDate(day);
      const dayAt = `${date}T23:00:00.000Z`;
      const sessionId = Number(openSession.run(date, at).lastInsertRowid);
      let firstItem: { saleId: number; itemId: number; productId: number } | null = null;
      for (let s = 0; s < SALES_PER_DAY; s += 1) {
        sales += 1;
        const lines = 3 + (sales % 3 === 0 ? 1 : 0);
        const total = lines * 500;
        const saleId = Number(
          insertSale.run(
            `venda-${String(sales).padStart(8, '0')}`,
            hash,
            sessionId,
            date,
            total,
            total,
            lines * 300,
            at,
          ).lastInsertRowid,
        );
        for (let line = 1; line <= lines; line += 1) {
          items += 1;
          const productId = ((sales * 7 + line * 131) % PRODUCTS) + 1;
          const itemId = Number(insertItem.run(saleId, line, productId).lastInsertRowid);
          insertMovement.run(productId, productId, 'sale', -1000, -300, null, itemId, at);
          firstItem ??= { saleId, itemId, productId };
        }
        const method = methods[sales % methods.length] ?? 'cash';
        insertPayment.run(saleId, method, total, total, Math.round((total * 150) / 10_000));
      }
      if (firstItem !== null) {
        const returnId = Number(
          insertReturn.run(firstItem.saleId, sessionId, dayAt).lastInsertRowid,
        );
        const returnItemId = Number(
          insertReturnItem.run(returnId, firstItem.itemId).lastInsertRowid,
        );
        insertRefund.run(returnId);
        insertReturnMovement.run(firstItem.productId, firstItem.productId, returnItemId, dayAt);
      }
      const lostProduct = (day % PRODUCTS) + 1;
      const adjustmentId = Number(insertAdjustment.run(lostProduct, dayAt).lastInsertRowid);
      insertAdjustmentMovement.run(lostProduct, lostProduct, adjustmentId, dayAt);
      closeSession.run(at, sessionId);
    }
  });
  db.exec('ANALYZE');
  return { db, dir, sales, items, seconds: (performance.now() - started) / 1000 };
}

describe('desempenho com 3 anos de dados (P5 e P6)', () => {
  let built: Built;
  beforeAll(() => {
    built = buildThreeYears();
  }, 600_000);
  afterAll(() => {
    built.db.close();
    rmSync(built.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('P5: finalizar a venda fica abaixo de 100 ms no p95', () => {
    const { db, sales, items, seconds } = built;
    expect(sales).toBeGreaterThanOrEqual(300_000);
    expect(items).toBeGreaterThanOrEqual(1_000_000);

    const now = new Date('2027-01-05T21:00:00.000Z');
    const sessionId = openCash(db, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, now).session.id;
    const times: number[] = [];
    for (let i = 0; i < SAMPLES; i += 1) {
      const productIds = [1, 2, 3].map((n) => ((i * 97 + n * 1009) % PRODUCTS) + 1);
      const start = performance.now();
      finalizeSale(
        db,
        {
          clientId: `medicao-${String(i).padStart(6, '0')}`,
          lines: productIds.map((productId) => ({
            productId,
            code: `P${String(productId)}`,
            packs: 2,
            unitPriceCents: 500,
          })),
          payments: [{ method: 'cash', amountCents: 5000 }],
        },
        SYSTEM_ACTOR,
        now,
      );
      times.push(performance.now() - start);
    }
    const p95 = percentile(times, 95);
    const summaryStart = performance.now();
    cashSummary(db, sessionId);
    const summaryMs = performance.now() - summaryStart;
    console.log(
      `P5 com ${String(sales)} vendas e ${String(items)} itens (montagem ${seconds.toFixed(1)} s): ` +
        `finalizar p95 ${p95.toFixed(1)} ms; contas do caixa ${summaryMs.toFixed(1)} ms`,
    );
    expect(p95).toBeLessThan(P5_LIMIT_MS);
  });

  it('P6: lucro de um mês abaixo de 0,5 s e de um ano abaixo de 2 s (com a resposta em JSON)', () => {
    const { db } = built;
    const measure = (from: string, to: string, runs: number): { p95: number; count: number } => {
      const times: number[] = [];
      let count = 0;
      for (let i = 0; i < runs; i += 1) {
        const start = performance.now();
        const report = profitReport(db, { from, to });
        JSON.stringify(report);
        times.push(performance.now() - start);
        count = report.totals.salesCount;
      }
      return { p95: percentile(times, 95), count };
    };
    const month = measure('2026-11-01', '2026-11-30', 20);
    const year = measure('2026-01-01', '2026-12-31', 5);
    console.log(
      `P6: lucro de um mês (${String(month.count)} vendas) p95 ${month.p95.toFixed(0)} ms; ` +
        `de um ano (${String(year.count)} vendas) p95 ${year.p95.toFixed(0)} ms`,
    );
    expect(month.count).toBe(30 * SALES_PER_DAY);
    expect(year.count).toBeGreaterThanOrEqual(364 * SALES_PER_DAY);
    expect(month.p95).toBeLessThan(P6_MONTH_LIMIT_MS);
    expect(year.p95).toBeLessThan(P6_YEAR_LIMIT_MS);
  });
});
