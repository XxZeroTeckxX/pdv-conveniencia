// Venda: o administrador e os donos vendem. O catálogo vai para a tela, que
// confere o carrinho em segundo plano e finaliza com o identificador gerado nela.
// Cancelamento e devolução: também o administrador e os donos, sem pedir o
// PIN de novo; a auditoria registra quem estava logado.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_SALE_LINES, MAX_SALE_PAYMENTS, PAYMENT_METHODS } from '@pdv/domain';
import { AppError } from '../errors.ts';
import { saleCatalog } from '../sales/catalog.ts';
import { cancelSale, returnItems } from '../sales/returns.ts';
import { checkSale, finalizeSale, getSale, listSales } from '../sales/sales.ts';
import { actorOf, clientOf, requireSession, type AccessDeps } from './access.ts';
import { cursorPage } from './paging.ts';
import { isoDate, parseInput } from './validation.ts';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const catalogQuery = z.object({ since: z.string().max(40).optional() });
const listQuery = z.object({
  cashSessionId: z.coerce.number().int().positive().optional(),
  businessDate: isoDate.optional(),
  product: z.string().max(100).optional(),
  beforeId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const line = z
  .object({
    productId: z.number().int().positive(),
    code: z.string().max(40).nullable(),
    packs: z.number().int(),
    unitPriceCents: z.number().int(),
  })
  .strict();
const lines = z.array(line).max(MAX_SALE_LINES);
const checkBody = z.object({ lines }).strict();
const saleBody = z
  .object({
    clientId: z.string().max(64),
    lines,
    expectedTotalCents: z.number().int().optional(),
    payments: z
      .array(z.object({ method: z.enum(PAYMENT_METHODS), amountCents: z.number().int() }).strict())
      .max(MAX_SALE_PAYMENTS),
  })
  .strict();

const returnBase = {
  clientId: z.string().max(64).optional(),
  seenReturns: z.number().int().min(0).optional(),
  reason: z.string().max(40),
  note: z.string().max(400).nullable(),
  restock: z.boolean(),
  refunds: z
    .array(z.object({ method: z.enum(PAYMENT_METHODS), amountCents: z.number().int() }).strict())
    .max(PAYMENT_METHODS.length),
};
const cancelBody = z.object(returnBase).strict();
const returnBody = z
  .object({
    ...returnBase,
    lines: z
      .array(z.object({ lineNo: z.number().int().positive(), qtyMilli: z.number().int() }).strict())
      .max(MAX_SALE_LINES),
  })
  .strict();

export function registerSaleRoutes(app: FastifyInstance, deps: AccessDeps): void {
  const db = () => deps.database.current;
  const user = { config: { access: 'user' as const } };

  app.get('/api/sales/catalog', user, (request) => {
    const { since } = parseInput(catalogQuery, request.query);
    return saleCatalog(db(), deps.now(), since);
  });

  app.post('/api/sales/check', user, (request) => {
    const body = parseInput(checkBody, request.body);
    return { check: checkSale(db(), body.lines, deps.now()) };
  });

  // Finaliza. O reenvio com o mesmo identificador devolve a venda já gravada.
  app.post('/api/sales', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(saleBody, request.body);
    return finalizeSale(db(), body, actorOf(session), deps.now());
  });

  app.get('/api/sales', user, (request) => {
    const query = parseInput(listQuery, request.query);
    const limit = query.limit ?? 50;
    const page = cursorPage(limit, (rows) => listSales(db(), { ...query, limit: rows }));
    return { sales: page.items, nextBeforeId: page.nextBeforeId };
  });

  app.get('/api/sales/:id', user, (request) => {
    const { id } = parseInput(idParams, request.params);
    const sale = getSale(db(), id);
    if (sale === null)
      throw new AppError('SALE_NOT_FOUND', 'Venda não encontrada.', { status: 404 });
    return { sale };
  });

  // Cancela a venda inteira (o que resta dela); reembolso no caixa aberto agora.
  app.post('/api/sales/:id/cancel', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(cancelBody, request.body);
    return {
      sale: cancelSale(db(), id, body, actorOf(session), deps.now(), clientOf(request).ip),
    };
  });

  // Devolve parte da venda, por unidade.
  app.post('/api/sales/:id/returns', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(returnBody, request.body);
    return {
      sale: returnItems(db(), id, body, actorOf(session), deps.now(), clientOf(request).ip),
    };
  });
}
