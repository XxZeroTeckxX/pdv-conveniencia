// Estoque: o administrador e os donos lançam entradas e ajustes; tudo fica
// no histórico de movimentações e na auditoria, com o nome de quem fez.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { countStock, removeStock } from '../stock/adjustments.ts';
import { createEntry, getEntry, listEntries, undoEntry } from '../stock/entries.ts';
import {
  productMovements,
  productStock,
  STOCK_ALERTS,
  STOCK_SORTS,
  stockAlertCounts,
  stockList,
} from '../stock/overview.ts';
import { AppError } from '../errors.ts';
import { actorOf, clientOf, requireSession, type AccessDeps } from './access.ts';
import { cursorPage } from './paging.ts';
import { isoDate, parseInput } from './validation.ts';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const pageQuery = z.object({
  beforeId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const listQuery = z.object({
  q: z.string().max(100).optional(),
  categoryId: z.union([z.literal('none'), z.coerce.number().int().positive()]).optional(),
  status: z.enum(['active', 'inactive', 'all']).optional(),
  alert: z.enum(STOCK_ALERTS).optional(),
  sort: z.enum(STOCK_SORTS).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
});
const entryBody = z
  .object({
    clientId: z.string().max(64).optional(),
    note: z.string().max(400).nullable(),
    lines: z
      .array(
        z
          .object({
            productId: z.number().int().positive(),
            packCode: z.string().max(40).nullable(),
            packFactorMilli: z.number().int().optional(),
            packs: z.number().int(),
            totalCostCents: z.number().int(),
            expiryDate: isoDate.nullable(),
          })
          .strict(),
      )
      .max(500),
  })
  .strict();
const removalBody = z
  .object({
    clientId: z.string().max(64).optional(),
    productId: z.number().int().positive(),
    reason: z.string().max(20),
    qtyMilli: z.number().int(),
    /** Ausente: vencido primeiro, depois o que vence antes; `null`: o que não tem validade. */
    expiryDate: isoDate.nullable().optional(),
    note: z.string().max(400).nullable(),
  })
  .strict();
const countBody = z
  .object({
    clientId: z.string().max(64).optional(),
    productId: z.number().int().positive(),
    countedQtyMilli: z.number().int(),
    expectedBalanceMilli: z.number().int().optional(),
    expiryDate: isoDate.nullable(),
    note: z.string().max(400).nullable(),
  })
  .strict();

export function registerStockRoutes(app: FastifyInstance, deps: AccessDeps): void {
  const db = () => deps.database.current;
  const user = { config: { access: 'user' as const } };

  app.get('/api/stock', user, (request) => {
    const query = parseInput(listQuery, request.query);
    return stockList(db(), query, deps.now());
  });

  app.get('/api/stock/alerts', user, () => ({ counts: stockAlertCounts(db(), deps.now()) }));

  app.get('/api/stock/products/:id', user, (request) => {
    const { id } = parseInput(idParams, request.params);
    return { stock: productStock(db(), id, deps.now()) };
  });

  app.get('/api/stock/products/:id/movements', user, (request) => {
    const { id } = parseInput(idParams, request.params);
    const query = parseInput(pageQuery, request.query);
    const limit = query.limit ?? 50;
    const page = cursorPage(limit, (rows) => productMovements(db(), id, { ...query, limit: rows }));
    return { movements: page.items, nextBeforeId: page.nextBeforeId };
  });

  app.get('/api/stock/entries', user, (request) => {
    const query = parseInput(pageQuery, request.query);
    const limit = query.limit ?? 50;
    const page = cursorPage(limit, (rows) => listEntries(db(), { ...query, limit: rows }));
    return { entries: page.items, nextBeforeId: page.nextBeforeId };
  });

  app.get('/api/stock/entries/:id', user, (request) => {
    const { id } = parseInput(idParams, request.params);
    const entry = getEntry(db(), id);
    if (entry === null) {
      throw new AppError('ENTRY_NOT_FOUND', 'Entrada não encontrada.', { status: 404 });
    }
    return { entry };
  });

  app.post('/api/stock/entries', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(entryBody, request.body);
    const entry = createEntry(db(), body, actorOf(session), deps.now(), clientOf(request).ip);
    return { entry };
  });

  app.post('/api/stock/entries/:id/undo', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const entry = undoEntry(db(), id, actorOf(session), deps.now(), clientOf(request).ip);
    return { entry };
  });

  app.post('/api/stock/adjustments', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(removalBody, request.body);
    const result = removeStock(db(), body, actorOf(session), deps.now(), clientOf(request).ip);
    return { result };
  });

  app.post('/api/stock/counts', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(countBody, request.body);
    const result = countStock(db(), body, actorOf(session), deps.now(), clientOf(request).ip);
    return { result };
  });
}
