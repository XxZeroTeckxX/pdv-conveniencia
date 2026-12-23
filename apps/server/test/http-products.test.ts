// Rotas de produtos e categorias: administrador e donos cadastram.
import { describe, expect, it } from 'vitest';
import { listAudit } from '../src/audit/audit.ts';
import { addUser, loginAs, startAuthApp, withSession, type AuthApp } from './helpers/auth-app.ts';

const LAN = '192.168.10.20';
const COCA_UN = '7894900011517';
const COCA_FARDO = '17894900011514';
const WRONG_DIGIT = '7894900011518';

function productBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Coca-Cola Lata 350ml',
    categoryId: null,
    priceCents: 600,
    refCost: 35_000,
    minStockMilli: 12_000,
    tracksExpiry: false,
    expiryAlertDays: null,
    codes: [
      { code: COCA_UN, factorMilli: 1000 },
      { code: COCA_FARDO, factorMilli: 12_000, label: 'Fardo 12', ownPriceCents: 6500 },
    ],
    ...overrides,
  };
}

async function ownerSession(ctx: AuthApp): Promise<{ cookies: Record<string, string> }> {
  const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
  return withSession(await loginAs(ctx, ownerId, '2222'));
}

describe('rotas de produtos', () => {
  it('sem login, nada de produtos nem categorias', async () => {
    const ctx = await startAuthApp();
    for (const url of [
      '/api/products',
      '/api/categories',
      '/api/products/1',
      `/api/products/by-code/${COCA_UN}`,
    ]) {
      const response = await ctx.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(401);
    }
    const create = await ctx.app.inject({
      method: 'POST',
      url: '/api/products',
      payload: productBody(),
    });
    expect(create.statusCode).toBe(401);
  });

  it('o dono cadastra, acha pelo código, muda o preço e vê o histórico', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/products',
      payload: productBody(),
      remoteAddress: LAN,
      ...session,
    });
    expect(created.statusCode).toBe(200);
    const { product } = created.json<{ product: { id: number; codes: unknown[] } }>();
    expect(product.codes).toHaveLength(2);

    const byCode = await ctx.app.inject({
      method: 'GET',
      url: `/api/products/by-code/${COCA_FARDO}`,
      ...session,
    });
    expect(byCode.json()).toMatchObject({
      product: { id: product.id, name: 'Coca-Cola Lata 350ml' },
      code: { code: COCA_FARDO, factorMilli: 12_000, priceCents: 6500 },
    });

    const saved = await ctx.app.inject({
      method: 'PUT',
      url: `/api/products/${String(product.id)}`,
      payload: productBody({ priceCents: 650 }),
      ...session,
    });
    expect(saved.json()).toMatchObject({ product: { priceCents: 650 } });

    const history = await ctx.app.inject({
      method: 'GET',
      url: `/api/products/${String(product.id)}/price-history`,
      ...session,
    });
    expect(history.json<{ history: unknown[] }>().history[0]).toMatchObject({
      field: 'price',
      oldValue: 600,
      newValue: 650,
      actor: 'Dona Maria',
    });

    const audit = listAudit(ctx.database.current).filter((entry) =>
      entry.action.startsWith('product_'),
    );
    expect(audit.map((entry) => [entry.action, entry.actor])).toEqual([
      ['product_updated', 'Dona Maria'],
      ['product_created', 'Dona Maria'],
    ]);
    expect(audit[1]?.ip).toBe(LAN);
  });

  it('código fora do padrão volta com o aviso; reenviado com a confirmação, salva', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    const body = productBody({ codes: [{ code: WRONG_DIGIT, factorMilli: 1000 }] });

    const warned = await ctx.app.inject({
      method: 'POST',
      url: '/api/products',
      payload: body,
      ...session,
    });
    expect(warned.statusCode).toBe(409);
    expect(warned.json()).toMatchObject({
      error: { code: 'CODE_NEEDS_CONFIRMATION', details: { codes: [{ code: WRONG_DIGIT }] } },
    });

    const confirmed = await ctx.app.inject({
      method: 'POST',
      url: '/api/products',
      payload: { ...body, confirmedCodes: [WRONG_DIGIT] },
      ...session,
    });
    expect(confirmed.statusCode).toBe(200);
  });

  it('código de outro produto: 409 com o nome dele', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    await ctx.app.inject({
      method: 'POST',
      url: '/api/products',
      payload: productBody(),
      ...session,
    });
    const again = await ctx.app.inject({
      method: 'POST',
      url: '/api/products',
      payload: productBody({ name: 'Outro' }),
      ...session,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({
      error: {
        code: 'CODE_TAKEN',
        details: { code: COCA_UN, productName: 'Coca-Cola Lata 350ml' },
      },
    });
  });

  it('lista e busca com filtros; código desconhecido e produto inexistente dão 404', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    await ctx.app.inject({
      method: 'POST',
      url: '/api/products',
      payload: productBody(),
      ...session,
    });
    await ctx.app.inject({
      method: 'POST',
      url: '/api/products',
      payload: productBody({
        name: 'Pão Francês',
        priceCents: 75,
        codes: [{ code: 'PAO', factorMilli: 1000 }],
      }),
      ...session,
    });

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/products?q=pao&status=active',
      ...session,
    });
    expect(list.json()).toMatchObject({ total: 1, products: [{ name: 'Pão Francês' }] });
    const none = await ctx.app.inject({
      method: 'GET',
      url: '/api/products?categoryId=none&limit=1',
      ...session,
    });
    expect(none.json()).toMatchObject({ total: 2 });
    expect(none.json<{ products: unknown[] }>().products).toHaveLength(1);

    const badQuery = await ctx.app.inject({
      method: 'GET',
      url: '/api/products?status=qualquer',
      ...session,
    });
    expect(badQuery.statusCode).toBe(400);

    const unknownCode = await ctx.app.inject({
      method: 'GET',
      url: '/api/products/by-code/123',
      ...session,
    });
    expect(unknownCode.statusCode).toBe(404);
    expect(unknownCode.json()).toMatchObject({ error: { code: 'PRODUCT_CODE_NOT_FOUND' } });
    const missing = await ctx.app.inject({ method: 'GET', url: '/api/products/999', ...session });
    expect(missing.statusCode).toBe(404);

    const suggestion = await ctx.app.inject({
      method: 'GET',
      url: `/api/products/suggest-code?name=${encodeURIComponent('Pão de queijo')}`,
      ...session,
    });
    expect(suggestion.json()).toEqual({ code: 'PAO2' });
  });

  it('recusa campo desconhecido e tipo errado', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    for (const payload of [
      productBody({ extra: 1 }),
      productBody({ priceCents: '6,00' }),
      productBody({ codes: [{ code: 'PAO', factorMilli: 1000, outro: true }] }),
    ]) {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/products',
        payload,
        ...session,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION' } });
    }
  });

  it('o dono cria, renomeia e desativa categoria', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/categories',
      payload: { name: 'Sorvetes' },
      ...session,
    });
    const { category } = created.json<{ category: { id: number } }>();
    const changed = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/categories/${String(category.id)}`,
      payload: { name: 'Sorvetes e picolés', active: false },
      ...session,
    });
    expect(changed.json()).toMatchObject({
      category: { name: 'Sorvetes e picolés', active: false },
    });
    const list = await ctx.app.inject({ method: 'GET', url: '/api/categories', ...session });
    expect(list.json<{ categories: { name: string }[] }>().categories.map((c) => c.name)).toContain(
      'Sorvetes e picolés',
    );
    const taken = await ctx.app.inject({
      method: 'POST',
      url: '/api/categories',
      payload: { name: 'agua' },
      ...session,
    });
    expect(taken.statusCode).toBe(409);
  });
});
