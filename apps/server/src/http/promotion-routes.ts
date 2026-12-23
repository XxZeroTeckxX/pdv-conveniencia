// Combos: o administrador e os donos cadastram e mudam; cada mudança vai
// para a auditoria com o nome de quem fez.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_GROUP_PRODUCTS, MAX_PROMOTION_GROUPS } from '@pdv/domain';
import { AppError } from '../errors.ts';
import {
  createCombo,
  getPromotion,
  listPromotions,
  updateCombo,
} from '../promotions/promotions.ts';
import { actorOf, clientOf, requireSession, type AccessDeps } from './access.ts';
import { parseInput } from './validation.ts';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const listQuery = z.object({ status: z.enum(['active', 'all']).optional() });
const comboBody = z
  .object({
    name: z.string().max(200),
    priceCents: z.number().int(),
    active: z.boolean().optional(),
    groups: z
      .array(
        z
          .object({
            qtyMilli: z.number().int(),
            productIds: z.array(z.number().int().positive()).max(MAX_GROUP_PRODUCTS),
          })
          .strict(),
      )
      .max(MAX_PROMOTION_GROUPS),
    clientId: z.string().max(64).optional(),
    openedAt: z.string().max(40).optional(),
  })
  .strict();

export function registerPromotionRoutes(app: FastifyInstance, deps: AccessDeps): void {
  const db = () => deps.database.current;
  const user = { config: { access: 'user' as const } };

  app.get('/api/promotions', user, (request) => {
    const { status } = parseInput(listQuery, request.query);
    return { promotions: listPromotions(db(), status ?? 'all') };
  });

  app.get('/api/promotions/:id', user, (request) => {
    const { id } = parseInput(idParams, request.params);
    const promotion = getPromotion(db(), id);
    if (promotion === null) {
      throw new AppError('PROMOTION_NOT_FOUND', 'Combo não encontrado.', { status: 404 });
    }
    return { promotion };
  });

  app.post('/api/promotions', user, (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(comboBody, request.body);
    return {
      promotion: createCombo(db(), body, actorOf(session), deps.now(), clientOf(request).ip),
    };
  });

  app.put('/api/promotions/:id', user, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const body = parseInput(comboBody, request.body);
    return {
      promotion: updateCombo(db(), id, body, actorOf(session), deps.now(), clientOf(request).ip),
    };
  });
}
