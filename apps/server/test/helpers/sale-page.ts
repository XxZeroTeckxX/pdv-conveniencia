// Uma loja com produtos, estoque e caixa aberto, já na tela Vender do Edge.
import type { Locator, Page } from 'playwright-core';
import { SYSTEM_ACTOR } from '../../src/audit/audit.ts';
import { openCash } from '../../src/cash/sessions.ts';
import { createProduct } from '../../src/products/products.ts';
import { createEntry } from '../../src/stock/entries.ts';
import { addUser, startAuthApp, type AuthApp } from './auth-app.ts';
import { enterWithPin, openArea, type Edge, type Viewport } from './edge.ts';

export const PIN = '2580';

export interface SaleProduct {
  name: string;
  code: string;
  priceCents: number;
  /** Quantos há no estoque. */
  units: number;
  /** Código do fardo de 12. */
  pack?: string;
}

export interface SalePage {
  ctx: AuthApp;
  page: Page;
  address: string;
  /** Na ordem em que foram pedidos. */
  productIds: number[];
}

export async function openSalePage(
  edge: Edge,
  products: readonly SaleProduct[],
  options: { cashOpen?: boolean; viewport?: Viewport } = {},
): Promise<SalePage> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  const db = ctx.database.current;
  const productIds = products.map(({ name, code, priceCents, units, pack }) => {
    const productId = createProduct(
      db,
      {
        name,
        categoryId: null,
        priceCents,
        refCost: 20_000,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        codes: [
          { code, factorMilli: 1000 },
          ...(pack === undefined ? [] : [{ code: pack, factorMilli: 12_000, label: 'Fardo 12' }]),
        ],
      },
      SYSTEM_ACTOR,
      ctx.clock.time,
    ).id;
    const line = { productId, packCode: code, packs: units, expiryDate: null };
    if (units > 0) {
      createEntry(
        db,
        { note: null, lines: [{ ...line, totalCostCents: units * 200 }] },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
    }
    return productId;
  });
  await addUser(ctx, 'Loja', 'admin', PIN);
  if (options.cashOpen !== false) {
    openCash(db, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, ctx.clock.time);
  }
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage(options.viewport ?? { width: 1024, height: 768 });
  await enterWithPin(page, address, 'Loja', PIN);
  await openArea(page, 'Vender');
  await page.getByLabel('Código do produto').waitFor();
  return { ctx, page, address, productIds };
}

export async function press(page: Page, ...keys: string[]): Promise<void> {
  for (const key of keys) await page.keyboard.press(key);
}

/** Escreve no campo da venda como uma pessoa (sem parecer o leitor) e tecla Enter. */
export async function typeInSale(page: Page, text: string): Promise<void> {
  await page.getByLabel('Código do produto').fill(text);
  await press(page, 'Enter');
}

export const cartRows = (page: Page): Locator => page.locator('.sale-cart tbody tr');

/** Quantas vendas o servidor gravou. */
export function recordedSales(ctx: AuthApp): number {
  const row = ctx.database.current.prepare('SELECT COUNT(*) AS n FROM sales').get();
  return (row as { n: number }).n;
}
