// Rotas da venda: catálogo, conferência, finalização com reenvio e consulta.
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { createEntry } from '../src/stock/entries.ts';
import { addUser, loginAs, startAuthApp, withSession, type AuthApp } from './helpers/auth-app.ts';

const UN = '7894900011517';

async function setup(
  ctx: AuthApp,
): Promise<{ session: { cookies: Record<string, string> }; productId: number }> {
  const db = ctx.database.current;
  const productId = createProduct(
    db,
    {
      name: 'Coca-Cola Lata 350ml',
      categoryId: null,
      priceCents: 600,
      refCost: 35_000,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes: [{ code: UN, factorMilli: 1000 }],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  ).id;
  createEntry(
    db,
    {
      note: null,
      lines: [{ productId, packCode: UN, packs: 2, totalCostCents: 400, expiryDate: null }],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
  const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
  return { session: withSession(await loginAs(ctx, ownerId, '2222')), productId };
}

describe('rotas da venda', () => {
  it('sem login, nada de venda', async () => {
    const ctx = await startAuthApp();
    for (const [method, url] of [
      ['GET', '/api/sales/catalog'],
      ['POST', '/api/sales/check'],
      ['POST', '/api/sales'],
      ['GET', '/api/sales'],
      ['GET', '/api/sales/1'],
    ] as const) {
      const response =
        method === 'POST'
          ? await ctx.app.inject({ method, url, payload: {} })
          : await ctx.app.inject({ method, url });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it('o dono confere, vende, reenvia sem duplicar e consulta', async () => {
    const ctx = await startAuthApp();
    const { session, productId } = await setup(ctx);
    const post = (url: string, payload: object) =>
      ctx.app.inject({ method: 'POST', url, payload, ...session });
    const get = (url: string) => ctx.app.inject({ method: 'GET', url, ...session });

    const catalog = (await get('/api/sales/catalog')).json<{
      products: { id: number }[];
      cursor: string;
      full: boolean;
    }>();
    expect(catalog.full).toBe(true);
    expect(catalog.products.map((item) => item.id)).toEqual([productId]);
    const delta = await get(`/api/sales/catalog?since=${encodeURIComponent(catalog.cursor)}`);
    expect(delta.json()).toMatchObject({ full: false });

    const lines = [{ productId, code: UN, packs: 3, unitPriceCents: 600 }];
    expect((await post('/api/sales/check', { lines })).json()).toEqual({
      check: {
        lines: [
          {
            index: 0,
            productId,
            description: 'Coca-Cola Lata 350ml',
            unitPriceCents: 600,
            priceChanged: false,
            shortfallMilli: 1000,
            warning: 'no_stock',
            discountCents: 0,
          },
        ],
        grossCents: 1800,
        discountCents: 0,
        totalCents: 1800,
        promotions: [],
        stockPolicy: 'allow-with-warning',
        blocked: false,
        cashOpen: false,
      },
    });

    const body = {
      clientId: 'f1d2a6c0-0000-4000-8000-000000000001',
      lines,
      payments: [{ method: 'cash', amountCents: 2000 }],
    };
    const closed = await post('/api/sales', body);
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toMatchObject({ error: { code: 'CASH_NOT_OPEN' } });

    openCash(ctx.database.current, { openingFloatCents: 0 }, SYSTEM_ACTOR, ctx.clock.time);
    const first = await post('/api/sales', body);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      sale: { id: 1, totalCents: 1800, changeCents: 200, actor: 'Dona Maria' },
      warnings: [{ lineNo: 1, warning: 'no_stock' }],
      replayed: false,
    });
    const again = await post('/api/sales', body);
    expect(again.json()).toMatchObject({ sale: { id: 1 }, replayed: true });
    const other = await post('/api/sales', {
      ...body,
      payments: [{ method: 'pix', amountCents: 1800 }],
    });
    expect(other.statusCode).toBe(409);
    expect(other.json()).toMatchObject({
      error: {
        code: 'SALE_ID_REUSED',
        // O que já entrou: a tela tira só isso.
        details: {
          saleId: 1,
          lines: lines.map(({ productId, code, packs }) => ({ productId, code, packs })),
        },
      },
    });

    expect((await get('/api/sales')).json()).toMatchObject({
      sales: [{ id: 1, totalCents: 1800, methods: ['cash'] }],
      nextBeforeId: null,
    });
    expect((await get('/api/sales/1')).json()).toMatchObject({ sale: { id: 1, items: [{}] } });
    expect((await get('/api/sales/99')).statusCode).toBe(404);
  });

  it('recusa corpo fora do formato', async () => {
    const ctx = await startAuthApp();
    const { session, productId } = await setup(ctx);
    for (const payload of [
      { lines: [{ productId, code: UN, packs: 1 }] },
      { lines: [{ productId, code: UN, packs: 1, unitPriceCents: 600, extra: 1 }] },
    ]) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/sales/check',
        payload,
        ...session,
      });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const badMethod = await ctx.app.inject({
      method: 'POST',
      url: '/api/sales',
      payload: {
        clientId: 'f1d2a6c0-0000-4000-8000-000000000001',
        lines: [{ productId, code: UN, packs: 1, unitPriceCents: 600 }],
        payments: [{ method: 'cheque', amountCents: 600 }],
      },
      ...session,
    });
    expect(badMethod.statusCode).toBe(400);
  });
});
