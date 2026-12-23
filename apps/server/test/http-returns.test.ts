// Rotas de cancelamento e devolução: administrador e donos, sem PIN de novo.
import { describe, expect, it } from 'vitest';
import { listAudit, SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { createEntry } from '../src/stock/entries.ts';
import { addUser, loginAs, startAuthApp, withSession, type AuthApp } from './helpers/auth-app.ts';

const LAN = '192.168.10.20';
const UN = '7894900011517';

async function setup(ctx: AuthApp): Promise<{
  session: { cookies: Record<string, string> };
  saleId: number;
}> {
  const db = ctx.database.current;
  const productId = createProduct(
    db,
    {
      name: 'Coca-Cola Lata 350ml',
      categoryId: null,
      priceCents: 600,
      refCost: 20_000,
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
      lines: [{ productId, packCode: UN, packs: 12, totalCostCents: 2400, expiryDate: null }],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
  openCash(db, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, ctx.clock.time);
  const saleId = finalizeSale(
    db,
    {
      clientId: 'venda-http-0001',
      lines: [{ productId, code: UN, packs: 3, unitPriceCents: 600 }],
      payments: [
        { method: 'pix', amountCents: 1000 },
        { method: 'cash', amountCents: 800 },
      ],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  ).sale.id;
  const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
  return { session: withSession(await loginAs(ctx, ownerId, '2222')), saleId };
}

describe('rotas de cancelamento e devolução', () => {
  it('sem login, nada', async () => {
    const ctx = await startAuthApp();
    for (const url of ['/api/sales/1/cancel', '/api/sales/1/returns']) {
      const response = await ctx.app.inject({ method: 'POST', url, payload: {} });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it('o dono devolve uma unidade e cancela o resto; a lista acha pelo produto', async () => {
    const ctx = await startAuthApp();
    const { session, saleId } = await setup(ctx);
    const post = (url: string, payload: object) =>
      ctx.app.inject({ method: 'POST', url, remoteAddress: LAN, payload, ...session });

    const returned = await post(`/api/sales/${String(saleId)}/returns`, {
      reason: 'defective',
      note: null,
      restock: false,
      refunds: [{ method: 'cash', amountCents: 600 }],
      lines: [{ lineNo: 1, qtyMilli: 1000 }],
    });
    expect(returned.statusCode).toBe(200);
    expect(returned.json()).toMatchObject({
      sale: { status: 'completed', refundedCents: 600, items: [{ returnedQtyMilli: 1000 }] },
    });

    const tooMuch = await post(`/api/sales/${String(saleId)}/returns`, {
      reason: 'defective',
      note: null,
      restock: true,
      refunds: [],
      lines: [{ lineNo: 1, qtyMilli: 5000 }],
    });
    expect(tooMuch.json()).toMatchObject({ error: { code: 'RETURN_QTY_TOO_BIG' } });

    const cancelled = await post(`/api/sales/${String(saleId)}/cancel`, {
      reason: 'other',
      note: 'cliente desistiu do resto',
      restock: true,
      refunds: [
        { method: 'pix', amountCents: 1000 },
        { method: 'cash', amountCents: 200 },
      ],
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({
      sale: { status: 'cancelled', cancelledBy: 'Dona Maria', refundedCents: 1800 },
    });
    const again = await post(`/api/sales/${String(saleId)}/cancel`, {
      reason: 'other',
      note: 'de novo',
      restock: true,
      refunds: [],
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: { code: 'SALE_ALREADY_CANCELLED' } });

    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/sales?product=coca&businessDate=2026-12-20',
      ...session,
    });
    expect(list.json()).toMatchObject({
      sales: [{ id: saleId, status: 'cancelled', refundedCents: 1800 }],
    });
    const audit = listAudit(ctx.database.current).filter((entry) =>
      entry.action.startsWith('sale_'),
    );
    expect(audit.map((entry) => [entry.action, entry.actor, entry.ip]).reverse()).toEqual([
      ['sale_returned', 'Dona Maria', LAN],
      ['sale_cancelled', 'Dona Maria', LAN],
    ]);
  });

  it('recusa corpo fora do formato', async () => {
    const ctx = await startAuthApp();
    const { session, saleId } = await setup(ctx);
    for (const [url, payload] of [
      [`/api/sales/${String(saleId)}/cancel`, { reason: 'defective', note: null, refunds: [] }],
      [
        `/api/sales/${String(saleId)}/cancel`,
        {
          reason: 'defective',
          note: null,
          restock: true,
          refunds: [{ method: 'cheque', amountCents: 1 }],
        },
      ],
      [
        `/api/sales/${String(saleId)}/returns`,
        {
          reason: 'defective',
          note: null,
          restock: true,
          refunds: [],
          lines: [{ lineNo: 0, qtyMilli: 1 }],
        },
      ],
    ] as const) {
      const response = await ctx.app.inject({ method: 'POST', url, payload, ...session });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const badDate = await ctx.app.inject({
      method: 'GET',
      url: '/api/sales?businessDate=20/12/2026',
      ...session,
    });
    expect(badDate.statusCode).toBe(400);
  });
});

describe('reenvio depois de a resposta se perder', () => {
  it('a mesma devolução reenviada não grava de novo; outro conteúdo com o mesmo id é recusado', async () => {
    const ctx = await startAuthApp();
    const { session, saleId } = await setup(ctx);
    const post = (url: string, payload: object) =>
      ctx.app.inject({ method: 'POST', url, remoteAddress: LAN, payload, ...session });
    const body = {
      clientId: 'devolucao-0001',
      reason: 'defective',
      note: null,
      restock: true,
      refunds: [{ method: 'cash', amountCents: 600 }],
      lines: [{ lineNo: 1, qtyMilli: 1000 }],
    };
    const first = await post(`/api/sales/${String(saleId)}/returns`, body);
    expect(first.statusCode).toBe(200);
    // A resposta se perdeu; a pessoa confirma de novo com o mesmo pedido.
    const again = await post(`/api/sales/${String(saleId)}/returns`, body);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({
      sale: { refundedCents: 600, returns: [{ kind: 'return' }] },
    });
    const count = ctx.database.current.prepare('SELECT count(*) AS n FROM returns').get() as {
      n: number;
    };
    expect(count.n).toBe(1);
    const other = await post(`/api/sales/${String(saleId)}/returns`, {
      ...body,
      lines: [{ lineNo: 1, qtyMilli: 2000 }],
      refunds: [{ method: 'cash', amountCents: 1200 }],
    });
    expect(other.statusCode).toBe(409);
    expect(other.json()).toMatchObject({ error: { code: 'RETURN_REQUEST_REUSED' } });

    // Cancelamento reenviado: devolve a venda cancelada, sem "já foi cancelada".
    const cancel = {
      clientId: 'cancelamento-0001',
      reason: 'customer_gave_up',
      note: null,
      restock: true,
      refunds: [
        { method: 'pix', amountCents: 1000 },
        { method: 'cash', amountCents: 200 },
      ],
    };
    expect((await post(`/api/sales/${String(saleId)}/cancel`, cancel)).statusCode).toBe(200);
    const cancelAgain = await post(`/api/sales/${String(saleId)}/cancel`, cancel);
    expect(cancelAgain.statusCode).toBe(200);
    expect(cancelAgain.json()).toMatchObject({ sale: { status: 'cancelled' } });
  });
});

describe('dois aparelhos na mesma venda', () => {
  it('a janela aberta antes da outra devolução é recusada com um aviso claro, e a venda diz quem gravou o quê', async () => {
    const ctx = await startAuthApp();
    const { session, saleId } = await setup(ctx);
    const giveBack = (clientId: string, seenReturns: number, action = 'returns') =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/sales/${String(saleId)}/${action}`,
        remoteAddress: LAN,
        payload: {
          clientId,
          seenReturns,
          reason: 'customer_gave_up',
          note: null,
          restock: true,
          refunds: [{ method: 'cash', amountCents: 600 }],
          ...(action === 'returns' ? { lines: [{ lineNo: 1, qtyMilli: 1000 }] } : {}),
        },
        ...session,
      });
    const first = await giveBack('aparelho-1-0001', 0);
    expect(first.statusCode).toBe(200);
    // A tela sabe qual pedido gravou cada devolução, e em que dia do caixa.
    expect(first.json()).toMatchObject({
      sale: {
        returns: [{ clientId: 'aparelho-1-0001', businessDate: '2026-12-20', restock: true }],
      },
    });
    for (const action of ['returns', 'cancel']) {
      const stale = await giveBack(`aparelho-2-${action}`, 0, action);
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({
        error: {
          code: 'SALE_CHANGED',
          message:
            'Esta venda teve outra devolução enquanto a janela estava aberta. Confira o que ' +
            'ainda falta e faça de novo.',
        },
      });
    }
    expect((await giveBack('aparelho-2-0002', 1)).statusCode).toBe(200);
  });
});
