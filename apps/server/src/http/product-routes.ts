// Produtos e categorias: o administrador e os donos cadastram e mudam preço
// e custo; tudo fica na auditoria e o preço também no histórico.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { createCategory, listCategories, updateCategory } from '../products/categories.ts';
import {
  createProduct,
  findProductByCode,
  getProduct,
  listPriceHistory,
  suggestInternalCode,
  updateProduct,
} from '../products/products.ts';
import { MAX_PAGE_SIZE, searchProducts } from '../products/search.ts';
import { actorOf, clientOf, requireSession, type AccessDeps } from './access.ts';
import { parseInput } from './validation.ts';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const categoryBody = z.object({ name: z.string().max(100) }).strict();
const categoryChanges = z
  .object({ name: z.string().max(100).optional(), active: z.boolean().optional() })
  .strict();

const codeBody = z
  .object({
    code: z.string().max(40),
    factorMilli: z.number().int(),
    label: z.string().max(60).nullable().optional(),
    ownPriceCents: z.number().int().nullable().optional(),
  })
  .strict();

const productBody = z
  .object({
    name: z.string().max(200),
    categoryId: z.number().int().positive().nullable(),
    priceCents: z.number().int(),
    refCost: z.number().int(),
    minStockMilli: z.number().int(),
    tracksExpiry: z.boolean(),
    expiryAlertDays: z.number().int().nullable(),
    active: z.boolean().optional(),
    codes: z.array(codeBody).max(50),
    confirmedCodes: z.array(z.string().max(40)).max(50).optional(),
    clientId: z.string().max(64).optional(),
    openedAt: z.string().max(40).optional(),
  })
  .strict();

const listQuery = z.object({
  q: z.string().max(100).optional(),
  categoryId: z.union([z.literal('none'), z.coerce.number().int().positive()]).optional(),
  status: z.enum(['active', 'inactive', 'all']).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
});
// Texto de qualquer tamanho: um nome ou um QR Code só não é encontrado.
const codeParams = z.object({ code: z.string().min(1) });
const suggestQuery = z.object({ name: z.string().max(200) });
const historyQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).optional() });

export function registerProductRoutes(app: FastifyInstance, deps: AccessDeps): void {
  const db = () => deps.database.current;
  const user = { config: { access: 'user' as const } };

  app.get('/api/categories', user, () => ({ categories: listCategories(db()) }));

  app.post('/api/categories', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(categoryBody, request.body);
    const category = createCategory(db(), body, actorOf(session), deps.now(), clientOf(request).ip);
    return { category };
  });

  app.patch('/api/categories/:id', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const changes = parseInput(categoryChanges, request.body);
    const category = updateCategory(
      db(),
      id,
      changes,
      actorOf(session),
      deps.now(),
      clientOf(request).ip,
    );
    return { category };
  });

  app.get('/api/products', user, (request) => {
    const query = parseInput(listQuery, request.query);
    return searchProducts(db(), query);
  });

  app.get('/api/products/by-code/:code', user, (request) => {
    const { code } = parseInput(codeParams, request.params);
    const found = findProductByCode(db(), code);
    if (found === null) {
      throw new AppError('PRODUCT_CODE_NOT_FOUND', 'Nenhum produto com esse código.', {
        status: 404,
      });
    }
    return found;
  });

  app.get('/api/products/suggest-code', user, (request) => {
    const { name } = parseInput(suggestQuery, request.query);
    return { code: suggestInternalCode(db(), name) };
  });

  app.get('/api/products/:id', user, (request) => {
    const { id } = parseInput(idParams, request.params);
    const product = getProduct(db(), id);
    if (product === null) {
      throw new AppError('PRODUCT_NOT_FOUND', 'Produto não encontrado.', { status: 404 });
    }
    return { product };
  });

  app.get('/api/products/:id/price-history', user, (request) => {
    const { id } = parseInput(idParams, request.params);
    const { limit } = parseInput(historyQuery, request.query);
    return { history: listPriceHistory(db(), id, limit) };
  });

  app.post('/api/products', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(productBody, request.body);
    const product = createProduct(db(), body, actorOf(session), deps.now(), clientOf(request).ip);
    return { product };
  });

  app.put('/api/products/:id', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(productBody, request.body);
    const product = updateProduct(
      db(),
      id,
      body,
      actorOf(session),
      deps.now(),
      clientOf(request).ip,
    );
    return { product };
  });
}
