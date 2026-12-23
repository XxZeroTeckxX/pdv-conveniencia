// Rotas de estoque: administrador e donos lançam entradas e ajustes.
import { describe, expect, it } from 'vitest';
import { listAudit } from '../src/audit/audit.ts';
import { createProduct } from '../src/products/products.ts';
import { addUser, loginAs, startAuthApp, withSession, type AuthApp } from './helpers/auth-app.ts';

const LAN = '192.168.10.20';
const FARDO = '17894900011514';

async function setup(
  ctx: AuthApp,
): Promise<{ session: { cookies: Record<string, string> }; productId: number }> {
  const productId = createProduct(
    ctx.database.current,
    {
      name: 'Coca-Cola Lata 350ml',
      categoryId: null,
      priceCents: 600,
      refCost: 35_000,
      minStockMilli: 30_000,
      tracksExpiry: true,
      expiryAlertDays: null,
      codes: [
        { code: '7894900011517', factorMilli: 1000 },
        { code: FARDO, factorMilli: 12_000 },
      ],
    },
    { userId: null, name: 'sistema' },
    ctx.clock.time,
  ).id;
  const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
  return { session: withSession(await loginAs(ctx, ownerId, '2222')), productId };
}

describe('rotas de estoque', () => {
  it('sem login, nada de estoque', async () => {
    const ctx = await startAuthApp();
    for (const [method, url] of [
      ['GET', '/api/stock'],
      ['GET', '/api/stock/alerts'],
      ['GET', '/api/stock/entries'],
      ['POST', '/api/stock/entries'],
      ['POST', '/api/stock/adjustments'],
      ['POST', '/api/stock/counts'],
    ] as const) {
      const response =
        method === 'POST'
          ? await ctx.app.inject({ method, url, payload: {} })
          : await ctx.app.inject({ method, url });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it('o dono lança entrada, vê o estoque, ajusta, conta e desfaz', async () => {
    const ctx = await startAuthApp();
    const { session, productId } = await setup(ctx);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/stock/entries',
      remoteAddress: LAN,
      payload: {
        note: 'Distribuidora',
        lines: [
          { productId, packCode: FARDO, packs: 2, totalCostCents: 5000, expiryDate: '2027-03-31' },
        ],
      },
      ...session,
    });
    expect(created.statusCode).toBe(200);
    const { entry } = created.json<{ entry: { id: number; canUndo: boolean } }>();
    expect(entry.canUndo).toBe(true);

    const list = await ctx.app.inject({ method: 'GET', url: '/api/stock?q=coca', ...session });
    expect(list.json()).toMatchObject({
      total: 1,
      items: [{ productId, balanceMilli: 24_000, alerts: ['below_min'] }],
    });
    const alerts = await ctx.app.inject({ method: 'GET', url: '/api/stock/alerts', ...session });
    expect(alerts.json()).toEqual({
      counts: { expired: 0, expiring: 0, below_min: 1, negative: 0 },
    });

    const adjusted = await ctx.app.inject({
      method: 'POST',
      url: '/api/stock/adjustments',
      payload: {
        productId,
        reason: 'breakage',
        qtyMilli: 2000,
        expiryDate: '2027-03-31',
        note: 'caiu',
      },
      ...session,
    });
    expect(adjusted.json()).toMatchObject({ result: { balanceMilli: 22_000 } });

    const counted = await ctx.app.inject({
      method: 'POST',
      url: '/api/stock/counts',
      payload: { productId, countedQtyMilli: 21_000, expiryDate: null, note: null },
      ...session,
    });
    expect(counted.json()).toMatchObject({ result: { changeMilli: -1000, balanceMilli: 21_000 } });

    const movements = await ctx.app.inject({
      method: 'GET',
      url: `/api/stock/products/${String(productId)}/movements?limit=2`,
      ...session,
    });
    expect(movements.json()).toMatchObject({
      movements: [
        { reason: 'inventory', actor: 'Dona Maria' },
        { reason: 'breakage', note: 'caiu' },
      ],
    });
    expect(movements.json<{ nextBeforeId: number | null }>().nextBeforeId).not.toBeNull();

    // Já saiu algo da entrada: não desfaz mais.
    const undo = await ctx.app.inject({
      method: 'POST',
      url: `/api/stock/entries/${String(entry.id)}/undo`,
      ...session,
    });
    expect(undo.statusCode).toBe(409);
    expect(undo.json()).toMatchObject({ error: { code: 'ENTRY_IN_USE' } });

    const audit = listAudit(ctx.database.current).filter((item) =>
      item.action.startsWith('stock_'),
    );
    expect(audit.map((item) => [item.action, item.actor])).toEqual([
      ['stock_counted', 'Dona Maria'],
      ['stock_adjusted', 'Dona Maria'],
      ['stock_entry_created', 'Dona Maria'],
    ]);
    expect(audit[2]?.ip).toBe(LAN);
  });

  it('desfazer pela rota; lista e detalhe das entradas', async () => {
    const ctx = await startAuthApp();
    const { session, productId } = await setup(ctx);
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/stock/entries',
      payload: {
        note: null,
        lines: [
          { productId, packCode: null, packs: 5, totalCostCents: 1500, expiryDate: '2027-01-31' },
        ],
      },
      ...session,
    });
    const id = created.json<{ entry: { id: number } }>().entry.id;
    const undone = await ctx.app.inject({
      method: 'POST',
      url: `/api/stock/entries/${String(id)}/undo`,
      ...session,
    });
    expect(undone.json()).toMatchObject({ entry: { reversedBy: 'Dona Maria', canUndo: false } });

    const list = await ctx.app.inject({ method: 'GET', url: '/api/stock/entries', ...session });
    expect(list.json()).toMatchObject({
      entries: [{ id, lineCount: 1, totalCostCents: 1500 }],
      nextBeforeId: null,
    });
    const detail = await ctx.app.inject({
      method: 'GET',
      url: `/api/stock/entries/${String(id)}`,
      ...session,
    });
    expect(detail.json()).toMatchObject({
      entry: { lines: [{ productName: 'Coca-Cola Lata 350ml', qtyMilli: 5000 }] },
    });
    const missing = await ctx.app.inject({
      method: 'GET',
      url: '/api/stock/entries/999',
      ...session,
    });
    expect(missing.statusCode).toBe(404);
  });

  it('recusa corpo fora do formato e regra quebrada com a mensagem', async () => {
    const ctx = await startAuthApp();
    const { session, productId } = await setup(ctx);
    for (const payload of [
      {
        note: null,
        lines: [
          { productId, packCode: null, packs: 1, totalCostCents: 100, expiryDate: '31/01/2027' },
        ],
      },
      { note: null, lines: [], extra: true },
    ]) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/stock/entries',
        payload,
        ...session,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION' } });
    }
    const noReason = await ctx.app.inject({
      method: 'POST',
      url: '/api/stock/adjustments',
      payload: { productId, reason: '', qtyMilli: 1000, note: null },
      ...session,
    });
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json()).toMatchObject({ error: { code: 'ADJUSTMENT_REASON_REQUIRED' } });
    const badAlert = await ctx.app.inject({
      method: 'GET',
      url: '/api/stock?alert=qualquer',
      ...session,
    });
    expect(badAlert.statusCode).toBe(400);
  });
});

describe('reenvio depois de a resposta se perder', () => {
  it('a mesma baixa reenviada não tira de novo; outro conteúdo com o mesmo id é recusado', async () => {
    const ctx = await startAuthApp();
    const { session, productId } = await setup(ctx);
    const post = (url: string, payload: object) =>
      ctx.app.inject({ method: 'POST', url, remoteAddress: LAN, payload, ...session });
    const entry = await post('/api/stock/entries', {
      note: null,
      lines: [
        { productId, packCode: FARDO, packs: 1, totalCostCents: 2400, expiryDate: '2027-03-31' },
      ],
    });
    expect(entry.statusCode).toBe(200);
    const body = {
      clientId: 'baixa-000001',
      productId,
      reason: 'breakage',
      qtyMilli: 2000,
      note: null,
    };
    const first = await post('/api/stock/adjustments', body);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ result: { changeMilli: -2000, balanceMilli: 10_000 } });
    const again = await post('/api/stock/adjustments', body);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    const stock = await ctx.app.inject({ method: 'GET', url: '/api/stock?q=coca', ...session });
    expect(stock.json()).toMatchObject({ items: [{ balanceMilli: 10_000 }] });
    const other = await post('/api/stock/adjustments', { ...body, qtyMilli: 3000 });
    expect(other.statusCode).toBe(409);
    expect(other.json()).toMatchObject({ error: { code: 'ADJUSTMENT_REQUEST_REUSED' } });
  });
});
