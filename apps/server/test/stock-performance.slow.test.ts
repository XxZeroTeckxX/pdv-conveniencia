// Volume de 3 anos nas telas de estoque: 10 mil produtos, 30 mil
// lotes e cerca de 1 milhão de movimentações, medidos pela API (com login), no p95.
// Meta: lista, estoque do produto e saldos para o FEFO bem
// abaixo de 100 ms; alertas (que olham todos os produtos) até 500 ms. Se não bastar, entra
// a tabela de saldos derivada prevista na arquitetura.
import { performance } from 'node:perf_hooks';
import { searchKey } from '@pdv/domain';
import { describe, expect, it } from 'vitest';
import { inTransaction } from '../src/db/connection.ts';
import { productLedger } from '../src/stock/ledger.ts';
import { addUser, loginAs, startAuthApp, withSession } from './helpers/auth-app.ts';

const PRODUCTS = 10_000;
const LOTS_PER_PRODUCT = 3;
const SALES_PER_PRODUCT = 100;
const LIST_LIMIT_MS = 100;
const ALERTS_LIMIT_MS = 500;
const LEDGER_LIMIT_MS = 10;

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

describe('desempenho do estoque com 3 anos de dados', () => {
  it('lista, alertas, estoque do produto e saldos para o FEFO dentro das metas', async () => {
    const ctx = await startAuthApp();
    const db = ctx.database.current;
    const at = '2026-12-20T12:00:00.000Z';
    // Validades: dois lotes antigos (já vencidos e zerados) e o atual, que vence em até 3
    // meses; 1 em cada 20 produtos com lote vencendo e 1 em cada 50 com lote vencido.
    const insertProduct = db.prepare(
      'INSERT INTO products (name, search_name, price_cents, ref_cost, min_stock_milli, tracks_expiry, created_at, updated_at) ' +
        'VALUES (?, ?, 500, 30000, ?, 1, ?, ?)',
    );
    const insertLot = db.prepare(
      'INSERT INTO stock_lots (product_id, entry_id, expiry_date, initial_qty_milli, total_cost_cents, created_at) VALUES (?, ?, ?, 40000, 12000, ?)',
    );
    const insertMovement = db.prepare(
      'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, entry_id, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    let movements = 0;
    const started = performance.now();
    inTransaction(db, () => {
      const entryIds: number[] = [];
      for (let month = 0; month < 36; month += 1) {
        entryIds.push(
          Number(
            db.prepare("INSERT INTO stock_entries (actor, at) VALUES ('teste', ?)").run(at)
              .lastInsertRowid,
          ),
        );
      }
      for (let i = 0; i < PRODUCTS; i += 1) {
        const name = `Produto de teste número ${String(i)} ${i % 2 === 0 ? 'lata' : 'pacote'}`;
        const productId = Number(
          insertProduct.run(name, searchKey(name), i % 7 === 0 ? 30_000 : 0, at, at)
            .lastInsertRowid,
        );
        const current = i % 50 === 0 ? '2026-12-10' : i % 20 === 0 ? '2026-12-24' : '2027-03-01';
        const expiries = ['2025-06-01', '2026-03-01', current];
        let sold = 0;
        for (let lot = 0; lot < LOTS_PER_PRODUCT; lot += 1) {
          const entryId = entryIds[(i + lot * 12) % entryIds.length] ?? 1;
          const lotId = Number(
            insertLot.run(productId, entryId, expiries[lot] ?? null, at).lastInsertRowid,
          );
          insertMovement.run(productId, lotId, 'entry', 40_000, 12_000, entryId, 'teste', at);
          movements += 1;
          const salesHere = lot < LOTS_PER_PRODUCT - 1 ? 40 : SALES_PER_PRODUCT - sold;
          for (let s = 0; s < salesHere; s += 1) {
            insertMovement.run(productId, lotId, 'sale', -1000, -300, null, 'teste', at);
            movements += 1;
          }
          sold += salesHere;
        }
      }
    });
    db.exec('ANALYZE');
    const built = performance.now() - started;

    const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
    const session = withSession(await loginAs(ctx, ownerId, '2222'));
    const get = async (url: string): Promise<number> => {
      const t0 = performance.now();
      const response = await ctx.app.inject({ method: 'GET', url, ...session });
      const elapsed = performance.now() - t0;
      expect(response.statusCode, url).toBe(200);
      return elapsed;
    };
    for (let i = 0; i < 3; i += 1) {
      await get('/api/stock?limit=50');
      await get('/api/stock/alerts');
    }

    const list: number[] = [];
    const alerts: number[] = [];
    const product: number[] = [];
    for (let round = 0; round < 10; round += 1) {
      list.push(await get('/api/stock?limit=50'));
      list.push(await get(`/api/stock?q=${encodeURIComponent('numero 77 lata')}`));
      list.push(await get('/api/stock?limit=50&offset=9900'));
      alerts.push(await get('/api/stock/alerts'));
      alerts.push(await get('/api/stock?alert=expiring'));
      alerts.push(await get('/api/stock?alert=below_min&limit=50'));
      product.push(await get(`/api/stock/products/${String(1 + round * 997)}`));
      product.push(await get(`/api/stock/products/${String(1 + round * 997)}/movements`));
    }
    const ledger: number[] = [];
    for (let i = 0; i < 300; i += 1) {
      const t0 = performance.now();
      const result = productLedger(db, 1 + ((i * 37) % PRODUCTS));
      ledger.push(performance.now() - t0);
      expect(result.totalQtyMilli).toBe(20_000);
    }

    const p95 = {
      list: percentile(list, 95),
      alerts: percentile(alerts, 95),
      product: percentile(product, 95),
      ledger: percentile(ledger, 95),
    };
    console.log(
      `Estoque com ${String(PRODUCTS)} produtos e ${String(movements)} movimentações ` +
        `(montado em ${(built / 1000).toFixed(1)} s): p95 lista ${p95.list.toFixed(1)} ms; ` +
        `alertas ${p95.alerts.toFixed(1)} ms; produto ${p95.product.toFixed(1)} ms; ` +
        `saldos para o FEFO ${p95.ledger.toFixed(2)} ms`,
    );
    expect(p95.list).toBeLessThanOrEqual(LIST_LIMIT_MS);
    expect(p95.product).toBeLessThanOrEqual(LIST_LIMIT_MS);
    expect(p95.ledger).toBeLessThanOrEqual(LEDGER_LIMIT_MS);
    expect(p95.alerts).toBeLessThanOrEqual(ALERTS_LIMIT_MS);
  }, 300_000);
});
