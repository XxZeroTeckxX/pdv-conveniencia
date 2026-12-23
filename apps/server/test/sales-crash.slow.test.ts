// Servidor encerrado à força no meio da transação da venda: ao
// reabrir o banco, nada da venda pela metade fica gravado, e o reenvio grava uma vez só.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import type { Database } from '../src/db/connection.ts';
import { openAppDatabase } from '../src/db/open-app-database.ts';
import { createProduct } from '../src/products/products.ts';
import { finalizeSale, type SaleInput } from '../src/sales/sales.ts';
import { createEntry } from '../src/stock/entries.ts';
import { productLedger } from '../src/stock/ledger.ts';
import { makeTempDir } from './helpers/temp-dir.ts';
import { testConfig } from './helpers/test-config.ts';

const CHILD = join(import.meta.dirname, 'helpers', 'crash-during-sale.ts');
const OPENED = new Date('2026-12-18T21:00:00.000Z');
const SOLD = new Date('2026-12-18T23:00:00.000Z');
const UN = '7894900011517';

function count(db: Database, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function runChild(args: string[]): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHILD, ...args], { windowsHide: true });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      resolve({ code, output });
    });
  });
}

describe('servidor encerrado à força no meio da venda', () => {
  it('ao reabrir, nada parcial no banco; o reenvio grava uma vez só', async () => {
    const dataDir = makeTempDir();
    const config = testConfig(dataDir);
    const first = openAppDatabase(config, '0.8.0').db;
    const productId = createProduct(
      first,
      {
        name: 'Água 500ml',
        categoryId: null,
        priceCents: 300,
        refCost: 10_000,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        codes: [{ code: UN, factorMilli: 1000 }],
      },
      SYSTEM_ACTOR,
      OPENED,
    ).id;
    createEntry(
      first,
      {
        note: null,
        lines: [{ productId, packCode: UN, packs: 12, totalCostCents: 1200, expiryDate: null }],
      },
      SYSTEM_ACTOR,
      OPENED,
    );
    openCash(first, { openingFloatCents: 0 }, SYSTEM_ACTOR, OPENED);
    const movementsBefore = count(first, 'stock_movements');
    first.close();

    const request: SaleInput = {
      clientId: 'queda-no-meio-0001',
      lines: [{ productId, code: UN, packs: 4, unitPriceCents: 300 }],
      payments: [{ method: 'cash', amountCents: 2000 }],
    };
    const child = await runChild([dataDir, JSON.stringify(request), SOLD.toISOString()]);
    expect(child.output).toContain('encerrando no meio da transação');
    expect(child.output).not.toContain('chegou ao fim');
    expect(child.code).not.toBe(0);

    const reopened = openAppDatabase(config, '0.8.0').db;
    try {
      expect(reopened.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(count(reopened, 'sales')).toBe(0);
      expect(count(reopened, 'sale_items')).toBe(0);
      expect(count(reopened, 'sale_payments')).toBe(0);
      expect(count(reopened, 'stock_movements')).toBe(movementsBefore);
      expect(productLedger(reopened, productId).totalQtyMilli).toBe(12_000);

      const result = finalizeSale(reopened, request, SYSTEM_ACTOR, SOLD);
      expect(result.replayed).toBe(false);
      expect(finalizeSale(reopened, request, SYSTEM_ACTOR, SOLD).replayed).toBe(true);
      expect(count(reopened, 'sales')).toBe(1);
      expect(productLedger(reopened, productId).totalQtyMilli).toBe(8000);
    } finally {
      reopened.close();
    }
  }, 60_000);
});
