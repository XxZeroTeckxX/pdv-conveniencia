// Rotas dos combos: administrador e donos cadastram; a venda usa os combos
// e recusa o total que mudou.
import { describe, expect, it } from 'vitest';
import { listAudit, SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { addUser, loginAs, startAuthApp, withSession, type AuthApp } from './helpers/auth-app.ts';

const LAN = '192.168.10.20';

async function setup(ctx: AuthApp): Promise<{
  session: { cookies: Record<string, string> };
  coca: number;
  salg: number;
}> {
  const db = ctx.database.current;
  const make = (name: string, priceCents: number, code: string): number =>
    createProduct(
      db,
      {
        name,
        categoryId: null,
        priceCents,
        refCost: 20_000,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        codes: [{ code, factorMilli: 1000 }],
      },
      SYSTEM_ACTOR,
      ctx.clock.time,
    ).id;
  const coca = make('Coca-Cola Lata 350ml', 600, 'COCA');
  const salg = make('Salgadinho de Milho', 900, 'SALG');
  const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
  return { session: withSession(await loginAs(ctx, ownerId, '2222')), coca, salg };
}

describe('rotas dos combos', () => {
  it('sem login, nada de combo', async () => {
    const ctx = await startAuthApp();
    for (const [method, url] of [
      ['GET', '/api/promotions'],
      ['GET', '/api/promotions/1'],
      ['POST', '/api/promotions'],
      ['PUT', '/api/promotions/1'],
    ] as const) {
      const response =
        method === 'GET'
          ? await ctx.app.inject({ method, url })
          : await ctx.app.inject({ method, url, payload: {} });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it('o dono cadastra; o catálogo leva o combo; a venda aplica e recusa total mudado', async () => {
    const ctx = await startAuthApp();
    const { session, coca, salg } = await setup(ctx);
    const send = (method: 'POST' | 'PUT', url: string, payload: object) =>
      ctx.app.inject({ method, url, remoteAddress: LAN, payload, ...session });
    const body = {
      name: 'Coca + Salgadinho',
      priceCents: 1800,
      groups: [
        { qtyMilli: 2000, productIds: [coca] },
        { qtyMilli: 1000, productIds: [salg] },
      ],
    };
    const created = await send('POST', '/api/promotions', body);
    expect(created.statusCode).toBe(200);
    const { promotion } = created.json<{ promotion: { id: number } }>();
    expect(created.json()).toMatchObject({
      promotion: { name: 'Coca + Salgadinho', active: true, normalRange: { minCents: 2100 } },
    });
    const duplicate = await send('POST', '/api/promotions', body);
    expect(duplicate.statusCode).toBe(409);

    const catalog = await ctx.app.inject({ method: 'GET', url: '/api/sales/catalog', ...session });
    expect(catalog.json()).toMatchObject({
      promotions: [{ id: promotion.id, type: 'combo', params: { priceCents: 1800 } }],
    });

    openCash(ctx.database.current, { openingFloatCents: 0 }, SYSTEM_ACTOR, ctx.clock.time);
    const lines = [
      { productId: coca, code: 'COCA', packs: 2, unitPriceCents: 600 },
      { productId: salg, code: 'SALG', packs: 1, unitPriceCents: 900 },
    ];
    const changed = await send('POST', '/api/sales', {
      clientId: 'venda-combo-http-1',
      lines,
      payments: [{ method: 'cash', amountCents: 2100 }],
      expectedTotalCents: 2100,
    });
    expect(changed.statusCode).toBe(409);
    expect(changed.json()).toMatchObject({
      error: { code: 'SALE_TOTAL_CHANGED', details: { totalCents: 1800 } },
    });
    const sold = await send('POST', '/api/sales', {
      clientId: 'venda-combo-http-2',
      lines,
      payments: [{ method: 'cash', amountCents: 2000 }],
      expectedTotalCents: 1800,
    });
    expect(sold.json()).toMatchObject({
      sale: { totalCents: 1800, discountCents: 300, changeCents: 200, promotions: [{ times: 1 }] },
    });

    const off = await send('PUT', `/api/promotions/${String(promotion.id)}`, {
      ...body,
      active: false,
    });
    expect(off.json()).toMatchObject({ promotion: { active: false } });
    const active = await ctx.app.inject({
      method: 'GET',
      url: '/api/promotions?status=active',
      ...session,
    });
    expect(active.json()).toEqual({ promotions: [] });
    expect(
      (await ctx.app.inject({ method: 'GET', url: '/api/promotions/999', ...session })).statusCode,
    ).toBe(404);
    const audit = listAudit(ctx.database.current).filter((entry) =>
      entry.action.startsWith('promotion_'),
    );
    expect(audit.every((entry) => entry.actor === 'Dona Maria' && entry.ip === LAN)).toBe(true);
  });

  it('recusa corpo fora do formato', async () => {
    const ctx = await startAuthApp();
    const { session, coca } = await setup(ctx);
    for (const payload of [
      { name: 'X', priceCents: '10', groups: [] },
      { name: 'X', priceCents: 10, groups: [{ qtyMilli: 1000, productIds: [coca], extra: 1 }] },
    ]) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/promotions',
        payload,
        ...session,
      });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });
});
