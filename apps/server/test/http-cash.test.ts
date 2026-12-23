// Rotas do caixa: administrador e donos abrem, lançam, fecham e reabrem.
import { describe, expect, it } from 'vitest';
import { listAudit } from '../src/audit/audit.ts';
import { addUser, loginAs, startAuthApp, withSession, type AuthApp } from './helpers/auth-app.ts';

const LAN = '192.168.10.20';
// O relógio do teste começa no domingo, 20/12/2026, às 18:00 da loja (fecha às 00:00).
const SUNDAY_2330 = new Date('2026-12-21T02:30:00.000Z');
const MONDAY_0100 = new Date('2026-12-21T04:00:00.000Z');

async function ownerSession(ctx: AuthApp): Promise<{ cookies: Record<string, string> }> {
  const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
  return withSession(await loginAs(ctx, ownerId, '2222'));
}

const CLOSE = {
  count: { notes: { '5000': 2 }, coinsCents: 50 },
  leftInDrawerCents: 10000,
  checked: { pix: null, debit: 0, credit: null },
  note: null,
};

describe('rotas do caixa', () => {
  it('sem login, nada de caixa', async () => {
    const ctx = await startAuthApp();
    for (const [method, url] of [
      ['GET', '/api/cash/status'],
      ['GET', '/api/cash/current'],
      ['GET', '/api/cash/sessions'],
      ['GET', '/api/cash/sessions/1'],
      ['POST', '/api/cash/open'],
      ['POST', '/api/cash/movements'],
      ['POST', '/api/cash/movements/1/undo'],
      ['POST', '/api/cash/close'],
      ['POST', '/api/cash/sessions/1/opening'],
      ['POST', '/api/cash/sessions/1/reopen'],
    ] as const) {
      const response =
        method === 'POST'
          ? await ctx.app.inject({ method, url, payload: {} })
          : await ctx.app.inject({ method, url });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it('o dono abre, lança, desfaz, fecha, reabre e vê o relatório', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    const post = (url: string, payload: object) =>
      ctx.app.inject({ method: 'POST', url, remoteAddress: LAN, payload, ...session });
    const get = (url: string) => ctx.app.inject({ method: 'GET', url, ...session });

    expect((await get('/api/cash/status')).json()).toEqual({
      open: null,
      today: '2026-12-20',
      canReopen: false,
    });
    expect((await get('/api/cash/current')).json()).toEqual({
      open: null,
      opening: { businessDate: '2026-12-20', suggestedFloatCents: null, blocked: null },
      reopenable: null,
      todayId: null,
    });

    const opened = await post('/api/cash/open', { openingFloatCents: 10000 });
    expect(opened.statusCode).toBe(200);
    const sessionId = opened.json<{ report: { session: { id: number } } }>().report.session.id;
    expect((await post('/api/cash/open', { openingFloatCents: 0 })).json()).toMatchObject({
      error: { code: 'CASH_ALREADY_OPEN' },
    });

    const supply = await post('/api/cash/movements', {
      type: 'supply',
      amountCents: 2000,
      reason: 'Troco',
    });
    expect(supply.statusCode).toBe(200);
    const supplyId = supply.json<{ movement: { id: number } }>().movement.id;
    const tooBig = await post('/api/cash/movements', {
      type: 'withdrawal',
      amountCents: 12001,
      reason: 'Depósito',
    });
    expect(tooBig.statusCode).toBe(409);
    expect(tooBig.json()).toMatchObject({ error: { code: 'CASH_WITHDRAWAL_TOO_BIG' } });
    expect((await post(`/api/cash/movements/${String(supplyId)}/undo`, {})).statusCode).toBe(200);

    const current = (await get('/api/cash/current')).json<{
      open: { summary: { expectedCashCents: number }; movements: unknown[] };
    }>();
    expect(current.open.summary.expectedCashCents).toBe(10000);
    expect(current.open.movements).toHaveLength(1);

    ctx.clock.time = SUNDAY_2330;
    const closed = await post('/api/cash/close', CLOSE);
    expect(closed.statusCode).toBe(200);
    expect(closed.json()).toMatchObject({
      report: {
        session: {
          status: 'closed',
          closing: { countedCashCents: 10050, expectedCashCents: 10000, differenceCents: 50 },
        },
        canReopen: true,
      },
    });

    const afterClose = (await get('/api/cash/current')).json<{
      opening: { blocked: string | null };
      reopenable: { id: number } | null;
    }>();
    expect(afterClose.opening.blocked).toMatch(/domingo, 20\/12\/2026/);
    expect(afterClose.reopenable?.id).toBe(sessionId);

    const reopened = await post(`/api/cash/sessions/${String(sessionId)}/reopen`, {});
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json()).toMatchObject({
      report: { session: { status: 'open', reopenCount: 1 }, summary: { withdrawalsCents: 50 } },
    });

    const list = (await get('/api/cash/sessions')).json<{ sessions: { id: number }[] }>();
    expect(list.sessions.map((item) => item.id)).toEqual([sessionId]);
    const report = await get(`/api/cash/sessions/${String(sessionId)}`);
    expect(report.json()).toMatchObject({ report: { session: { id: sessionId } } });
    expect((await get('/api/cash/sessions/999')).statusCode).toBe(404);

    const cashAudit = listAudit(ctx.database.current).filter((entry) =>
      entry.action.startsWith('cash_'),
    );
    expect(cashAudit.map((entry) => entry.action).reverse()).toEqual([
      'cash_opened',
      'cash_supply',
      'cash_movement_reversed',
      'cash_closed',
      'cash_reopened',
    ]);
    expect(cashAudit.every((entry) => entry.actor === 'Dona Maria' && entry.ip === LAN)).toBe(true);
  });

  it('o fechamento leva o que a tela mostrou, e a reabertura, onde está o dinheiro', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    const post = (url: string, payload: object) =>
      ctx.app.inject({ method: 'POST', url, remoteAddress: LAN, payload, ...session });
    const opened = await post('/api/cash/open', { openingFloatCents: 10000 });
    const sessionId = opened.json<{ report: { session: { id: number } } }>().report.session.id;
    const seen = {
      sessionId,
      reopenCount: 0,
      expectedCashCents: 9000,
      totals: { pix: 0, debit: 0, credit: 0 },
    };
    const changed = await post('/api/cash/close', { ...CLOSE, seen });
    expect(changed.statusCode).toBe(409);
    expect(changed.json()).toMatchObject({
      error: {
        code: 'CASH_CHANGED',
        details: { report: { summary: { expectedCashCents: 10000 } } },
      },
    });
    const right = { ...CLOSE, seen: { ...seen, expectedCashCents: 10000 } };
    expect((await post('/api/cash/close', right)).statusCode).toBe(200);
    const other = await post('/api/cash/close', { ...right, note: 'Outro' });
    expect(other.json()).toMatchObject({
      error: { code: 'CASH_SESSION_CLOSED', details: { sessionId } },
    });
    const reopened = await post(`/api/cash/sessions/${String(sessionId)}/reopen`, {
      takenOutBack: true,
    });
    expect(reopened.json()).toMatchObject({
      report: { session: { status: 'open' }, summary: { withdrawalsCents: 0 } },
    });
  });

  it('aviso de caixa aberto: domingo fecha à 00:00, aviso na segunda à 01:00', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    await ctx.app.inject({
      method: 'POST',
      url: '/api/cash/open',
      payload: { openingFloatCents: 0 },
      ...session,
    });
    const status = async () =>
      (await ctx.app.inject({ method: 'GET', url: '/api/cash/status', ...session })).json<{
        open: { overdue: boolean; deadline: string };
      }>().open;
    expect(await status()).toMatchObject({
      overdue: false,
      deadline: MONDAY_0100.toISOString(),
    });
    ctx.clock.time = MONDAY_0100;
    expect((await status()).overdue).toBe(true);
  });

  it('recusa corpo fora do formato', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    for (const [url, payload] of [
      ['/api/cash/open', { openingFloatCents: '100' }],
      ['/api/cash/open', { openingFloatCents: 100, extra: 1 }],
      ['/api/cash/movements', { type: 'supply', amountCents: 1 }],
      ['/api/cash/close', { ...CLOSE, checked: { pix: null } }],
    ] as const) {
      const response = await ctx.app.inject({ method: 'POST', url, payload, ...session });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });
});

describe('reenvio depois de a resposta se perder', () => {
  it('a mesma sangria reenviada não grava de novo; outro conteúdo com o mesmo id é recusado', async () => {
    const ctx = await startAuthApp();
    const session = await ownerSession(ctx);
    const post = (url: string, payload: object) =>
      ctx.app.inject({ method: 'POST', url, remoteAddress: LAN, payload, ...session });
    expect((await post('/api/cash/open', { openingFloatCents: 10000 })).statusCode).toBe(200);
    const body = {
      clientId: 'sangria-0001',
      type: 'withdrawal',
      amountCents: 3000,
      reason: 'Cofre',
    };
    const first = await post('/api/cash/movements', body);
    expect(first.statusCode).toBe(200);
    const again = await post('/api/cash/movements', body);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    const count = ctx.database.current
      .prepare('SELECT count(*) AS n FROM cash_movements')
      .get() as {
      n: number;
    };
    expect(count.n).toBe(1);
    const other = await post('/api/cash/movements', { ...body, amountCents: 4000 });
    expect(other.statusCode).toBe(409);
    expect(other.json()).toMatchObject({ error: { code: 'CASH_REQUEST_REUSED' } });
  });
});
