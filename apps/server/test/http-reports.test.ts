// Rotas dos relatórios: só com login; período conferido.
import { describe, expect, it } from 'vitest';
import { addUser, loginAs, startAuthApp, withSession } from './helpers/auth-app.ts';
import { FRI, SAT, twoDays } from './helpers/two-days.ts';

const ROUTES = [
  `/api/reports/profit?from=${FRI}&to=${SAT}`,
  `/api/reports/sales?from=${FRI}&to=${SAT}`,
  `/api/reports/products?from=${FRI}&to=${SAT}`,
  '/api/reports/stock',
  '/api/reports/expiry',
  '/api/reports/margins',
  `/api/reports/closings?from=${FRI}&to=${SAT}`,
];

describe('rotas dos relatórios', () => {
  it('sem login, nada de relatório', async () => {
    const ctx = await startAuthApp();
    for (const url of ROUTES) {
      expect((await ctx.app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
  });

  it('o dono vê todos; o período é conferido', async () => {
    const ctx = await startAuthApp();
    twoDays(ctx.database.current);
    const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
    const session = withSession(await loginAs(ctx, ownerId, '2222'));
    const get = (url: string) => ctx.app.inject({ method: 'GET', url, ...session });
    for (const url of ROUTES) expect((await get(url)).statusCode, url).toBe(200);

    expect((await get(ROUTES[0] ?? '')).json()).toMatchObject({
      period: { from: FRI, to: SAT },
      totals: { revenueCents: 3429, resultCents: 793 },
    });
    expect((await get(`/api/reports/products?from=${FRI}&to=${SAT}`)).json()).toMatchObject({
      products: [
        { name: 'Coca-Cola Lata 350ml' },
        { name: 'Gelo 5kg' },
        { name: 'Salgadinho de Milho' },
      ],
    });
    expect((await get('/api/reports/expiry?days=30')).json()).toMatchObject({ days: 30, lots: [] });

    const backwards = await get(`/api/reports/profit?from=${SAT}&to=${FRI}`);
    expect(backwards.statusCode).toBe(400);
    expect(backwards.json()).toMatchObject({
      error: { code: 'REPORT_PERIOD_INVALID', message: 'A data inicial passa da final.' },
    });
    expect((await get('/api/reports/sales?from=18/12/2026&to=2026-12-19')).statusCode).toBe(400);
    expect((await get('/api/reports/expiry?days=999')).statusCode).toBe(400);
  });
});
