// Operações sorteadas (sempre as mesmas, pela semente) conferidas contra contas feitas aqui,
// sem usar as do sistema: o que há na prateleira, os lotes e o lucro do dia.
import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import type { Database } from '../src/db/connection.ts';
import { profitReport } from '../src/reports/profit.ts';
import { cancelSale, returnItems } from '../src/sales/returns.ts';
import { finalizeSale, getSale } from '../src/sales/sales.ts';
import { countStock, removeStock } from '../src/stock/adjustments.ts';
import { getEntry, listEntries, undoEntry } from '../src/stock/entries.ts';
import { productLedger } from '../src/stock/ledger.ts';
import { freshAppDatabase } from './helpers/app-db.ts';
import { ANA, FRI, FRI_18H, product, stockIn } from './helpers/two-days.ts';

const ACTOR: Actor = ANA;

/** Sorteio repetível (mulberry32). */
function dice(seed: number): (max: number) => number {
  let state = seed;
  return (max) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % max;
  };
}

/** O que os lotes e o saldo sem lote têm que obedecer sempre. */
function checkLedger(db: Database, productId: number): void {
  const { lots, lotless } = productLedger(db, productId);
  for (const lot of lots) expect(lot.costCents).toBeGreaterThanOrEqual(0);
  expect(lotless.qtyMilli).toBeLessThanOrEqual(0);
  expect(lotless.costCents).toBeLessThanOrEqual(0);
  if (lotless.qtyMilli === 0) expect(lotless.costCents).toBe(0);
  // Lote vazio não guarda custo, e o de uma entrada nunca tem mais do que chegou nela.
  const wrong = db
    .prepare(
      'SELECT count(*) AS n FROM (SELECT sum(m.qty_milli) AS qty, sum(m.cost_cents) AS cost, ' +
        'l.entry_id, l.initial_qty_milli AS came, l.total_cost_cents AS paid ' +
        'FROM stock_movements m JOIN stock_lots l ON l.id = m.lot_id ' +
        'WHERE m.product_id = ? GROUP BY m.lot_id) WHERE qty < 0 OR (qty = 0 AND cost <> 0) ' +
        'OR (entry_id IS NOT NULL AND (qty > came OR cost > paid))',
    )
    .get(productId) as { n: number };
  expect(wrong.n).toBe(0);
}

describe('estoque e lucro com operações sorteadas', () => {
  it.each([1, 2, 3, 4])('semente %i: prateleira, lotes e lucro fecham', (seed) => {
    const { db } = freshAppDatabase();
    const roll = dice(seed);
    const items = ['UM', 'DOIS'].map((code) => ({
      code,
      id: product(db, `Produto ${code}`, null, 1000, 10_000 * (1 + roll(6)), code),
      shelf: 0,
      received: 0, // entradas que valem
      counts: 0,
      opened: false, // a loja já disse quanto tinha
    }));
    openCash(db, { openingFloatCents: 10_000_000 }, ACTOR, FRI_18H);
    let clock = FRI_18H.getTime();
    const sales: number[] = [];
    let money = 0;
    let undone = 0;

    for (let step = 0; step < 150; step += 1) {
      clock += 60_000;
      const now = new Date(clock);
      const item = items[roll(items.length)];
      if (item === undefined) throw new Error('sorteio');
      const action = roll(11);
      if (action < 2) {
        const units = 1 + roll(9);
        stockIn(db, item.id, item.code, units, roll(900) * units, now);
        item.shelf += units;
        item.received += 1;
      } else if (action < 6) {
        const packs = 1 + roll(6);
        const { sale } = finalizeSale(
          db,
          {
            clientId: `sorteada-${String(seed)}-${String(step)}`,
            lines: [{ productId: item.id, code: item.code, packs, unitPriceCents: 1000 }],
            payments: [{ method: 'cash', amountCents: packs * 1000 }],
          },
          ACTOR,
          now,
        );
        sales.push(sale.id);
        item.shelf -= packs;
        money += packs * 1000;
      } else if (action < 8) {
        const sale = getSale(db, sales[roll(Math.max(1, sales.length))] ?? 0);
        const line = sale?.items[0];
        if (sale === null || line === undefined || sale.status === 'cancelled') continue;
        const left = (line.qtyMilli - line.returnedQtyMilli) / 1000;
        if (left === 0) continue;
        const all = roll(2) === 0;
        const units = all ? left : 1 + roll(left);
        const restock = roll(4) > 0;
        const request = {
          reason: 'customer_gave_up',
          note: null,
          restock,
          refunds: [{ method: 'cash' as const, amountCents: units * 1000 }],
        };
        const updated = all
          ? cancelSale(db, sale.id, request, ACTOR, now)
          : returnItems(
              db,
              sale.id,
              { ...request, lines: [{ lineNo: 1, qtyMilli: units * 1000 }] },
              ACTOR,
              now,
            );
        const back = (updated.returns.at(-1)?.items[0]?.restockedQtyMilli ?? 0) / 1000;
        const owner = items.find((other) => other.id === line.productId);
        if (owner === undefined) throw new Error('produto');
        expect(back).toBe(restock ? units : 0);
        owner.shelf += back;
        money -= units * 1000;
        // Devolvida inteira, o custo dela volta inteiro.
        const total = updated.items[0];
        if (all) expect(total?.returnedCostCents).toBe(total?.costCents);
        else expect(total?.returnedCostCents).toBeLessThanOrEqual(total?.costCents ?? 0);
        checkLedger(db, owner.id);
      } else if (action === 10) {
        // Desfaz uma entrada, se nada dela saiu depois.
        const entries = listEntries(db, { limit: 5 });
        const entry = getEntry(db, entries[roll(Math.max(1, entries.length))]?.id ?? 0);
        const [line] = entry?.lines ?? [];
        const owner = items.find((other) => other.id === line?.productId);
        if (entry?.canUndo !== true || line === undefined || owner === undefined) continue;
        undoEntry(db, entry.id, ACTOR, now);
        undone += 1;
        owner.shelf -= line.qtyMilli / 1000;
        owner.received -= 1;
        checkLedger(db, owner.id);
      } else if (action === 8) {
        if (item.shelf <= 0) continue;
        const units = 1 + roll(item.shelf);
        removeStock(
          db,
          { productId: item.id, reason: 'loss', qtyMilli: units * 1000, note: null },
          ACTOR,
          now,
        );
        item.shelf -= units;
      } else {
        const counted = roll(8);
        const { lots, lotless } = productLedger(db, item.id);
        const inLots = lots.reduce((sum, lot) => sum + lot.qtyMilli, 0);
        const more = counted * 1000 > Math.max(0, inLots + lotless.qtyMilli);
        item.opened ||= more && (item.counts === 0 || item.received === 0);
        item.counts += 1;
        const result = countStock(
          db,
          { productId: item.id, countedQtyMilli: counted * 1000, expiryDate: null, note: null },
          ACTOR,
          now,
        );
        item.shelf = counted;
        expect(result.opening).toBe(item.opened);
      }
      expect(productLedger(db, item.id).totalQtyMilli).toBe(item.shelf * 1000);
      checkLedger(db, item.id);
    }

    // O lucro é o dinheiro que entrou menos a mercadoria que se foi, pelo livro do estoque.
    const { totals } = profitReport(db, { from: FRI, to: FRI });
    const gone = db
      .prepare(
        'SELECT coalesce(sum(m.cost_cents), 0) AS cents FROM stock_movements m ' +
          'LEFT JOIN stock_adjustments a ON a.id = m.adjustment_id ' +
          "WHERE m.type NOT IN ('entry', 'entry_reversal') " +
          "AND NOT (m.type = 'adjustment' AND (m.lot_id IS NULL OR a.kind IS NOT NULL))",
      )
      .get() as { cents: number };
    expect(totals.revenueCents).toBe(money);
    expect(totals.resultCents).toBe(money + gone.cents);
    expect(totals.returnLossCents).toBeGreaterThanOrEqual(0);
    expect(undone).toBeGreaterThan(0);
  });
});
