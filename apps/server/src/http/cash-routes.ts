// Caixa: o administrador e os donos abrem, lançam sangria e suprimento,
// fecham e reabrem. Cada ação fica na auditoria com o nome de quem fez.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { addCashMovement, undoCashMovement } from '../cash/movements.ts';
import {
  cashCurrent,
  cashStatus,
  closeCash,
  correctOpeningFloat,
  getCashReport,
  listCashSessions,
  openCash,
  reopenCash,
} from '../cash/sessions.ts';
import { AppError } from '../errors.ts';
import { actorOf, clientOf, requireSession, type AccessDeps } from './access.ts';
import { cursorPage } from './paging.ts';
import { parseInput } from './validation.ts';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const pageQuery = z.object({
  beforeId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const openBody = z.object({ openingFloatCents: z.number().int() }).strict();
/** Troco inicial digitado errado: o certo e o que a tela mostrava. */
const correctionBody = z
  .object({ openingFloatCents: z.number().int(), fromCents: z.number().int() })
  .strict();
const movementBody = z
  .object({
    clientId: z.string().max(64).optional(),
    type: z.string().max(20),
    amountCents: z.number().int(),
    reason: z.string().max(400),
  })
  .strict();
const checkedValue = z.number().int().nullable();
const systemValue = z.number().int();
/** O que a tela mostrou antes de fechar. */
const seenCash = z
  .object({
    sessionId: z.number().int().positive(),
    reopenCount: z.number().int(),
    expectedCashCents: systemValue,
    totals: z.object({ pix: systemValue, debit: systemValue, credit: systemValue }).strict(),
  })
  .strict();
const closeBody = z
  .object({
    count: z
      .object({
        notes: z.record(z.string().max(10), z.number().int()),
        coinsCents: z.number().int(),
      })
      .strict(),
    leftInDrawerCents: z.number().int(),
    checked: z.object({ pix: checkedValue, debit: checkedValue, credit: checkedValue }).strict(),
    note: z.string().max(1000).nullable(),
    seen: seenCash.optional(),
  })
  .strict();
/** Onde está o dinheiro tirado ao fechar e quanto saiu de verdade. */
const reopenBody = z
  .object({ takenOutBack: z.boolean().optional(), takenOutCents: z.number().int().optional() })
  .strict();

export function registerCashRoutes(app: FastifyInstance, deps: AccessDeps): void {
  const db = () => deps.database.current;
  const user = { config: { access: 'user' as const } };

  // Leve: para a faixa de aviso de caixa aberto, consultada de tempos em tempos.
  app.get('/api/cash/status', user, () => cashStatus(db(), deps.now()));

  app.get('/api/cash/current', user, () => cashCurrent(db(), deps.now()));

  app.get('/api/cash/sessions', user, (request) => {
    const query = parseInput(pageQuery, request.query);
    const limit = query.limit ?? 50;
    const page = cursorPage(limit, (rows) => listCashSessions(db(), { ...query, limit: rows }));
    return { sessions: page.items, nextBeforeId: page.nextBeforeId };
  });

  app.get('/api/cash/sessions/:id', user, (request) => {
    const { id } = parseInput(idParams, request.params);
    const report = getCashReport(db(), id, deps.now());
    if (report === null) {
      throw new AppError('CASH_NOT_FOUND', 'Caixa não encontrado.', { status: 404 });
    }
    return { report };
  });

  app.post('/api/cash/open', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(openBody, request.body);
    return {
      report: openCash(db(), body, actorOf(session), deps.now(), clientOf(request).ip),
    };
  });

  app.post('/api/cash/sessions/:id/opening', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(correctionBody, request.body);
    return {
      report: correctOpeningFloat(
        db(),
        id,
        body,
        actorOf(session),
        deps.now(),
        clientOf(request).ip,
      ),
    };
  });

  app.post('/api/cash/movements', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(movementBody, request.body);
    return {
      movement: addCashMovement(db(), body, actorOf(session), deps.now(), clientOf(request).ip),
    };
  });

  app.post('/api/cash/movements/:id/undo', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    return {
      movement: undoCashMovement(db(), id, actorOf(session), deps.now(), clientOf(request).ip),
    };
  });

  app.post('/api/cash/close', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(closeBody, request.body);
    return {
      report: closeCash(db(), body, actorOf(session), deps.now(), clientOf(request).ip),
    };
  });

  app.post('/api/cash/sessions/:id/reopen', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(reopenBody, request.body ?? {});
    return {
      report: reopenCash(db(), id, actorOf(session), deps.now(), clientOf(request).ip, body),
    };
  });
}
