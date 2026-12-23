// Tela Usuários (só administrador) e troca do próprio PIN (qualquer usuário).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LoginGuard } from '../auth/login-guard.ts';
import { changeOwnPin, createUser, listUsers, resetPin, updateUser } from '../users/users.ts';
import { actorOf, clientOf, requireSession, type AccessDeps } from './access.ts';
import { parseInput } from './validation.ts';

const idParams = z.object({ id: z.coerce.number().int().positive() });
const newUserBody = z.object({
  name: z.string().max(100),
  role: z.string().max(20),
  pin: z.string().max(10),
});
const changesBody = z
  .object({
    name: z.string().max(100).optional(),
    role: z.string().max(20).optional(),
    active: z.boolean().optional(),
  })
  .strict();
const pinBody = z.object({ pin: z.string().max(10) });
const ownPinBody = z.object({ currentPin: z.string().max(10), newPin: z.string().max(10) });

export function registerUserRoutes(
  app: FastifyInstance,
  deps: AccessDeps & { loginGuard: LoginGuard },
): void {
  const db = () => deps.database.current;

  app.get('/api/users', { config: { access: 'admin' } }, () => ({ users: listUsers(db()) }));

  app.post('/api/users', { config: { access: 'admin' } }, async (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(newUserBody, request.body);
    const user = await createUser(db(), body, actorOf(session), deps.now(), {
      ip: clientOf(request).ip,
    });
    return { user };
  });

  app.patch('/api/users/:id', { config: { access: 'admin' } }, (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const changes = parseInput(changesBody, request.body);
    const user = updateUser(db(), id, changes, actorOf(session), deps.now(), clientOf(request).ip);
    return { user };
  });

  app.post('/api/users/:id/pin', { config: { access: 'admin' } }, async (request) => {
    const session = requireSession(request, deps);
    const { id } = parseInput(idParams, request.params);
    const { pin } = parseInput(pinBody, request.body);
    await resetPin(db(), id, pin, actorOf(session), deps.now(), {
      ip: clientOf(request).ip,
      keepTokenHash: session.tokenHash,
    });
    return { ok: true };
  });

  app.post('/api/me/pin', { config: { access: 'user' } }, async (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(ownPinBody, request.body);
    await changeOwnPin(
      db(),
      deps.loginGuard,
      actorOf(session),
      body.currentPin,
      body.newPin,
      deps.now(),
      {
        ip: clientOf(request).ip,
        keepTokenHash: session.tokenHash,
      },
    );
    return { ok: true };
  });
}
