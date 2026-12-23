// Login, saída, troca rápida e primeiro acesso.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { recordAudit, SYSTEM_ACTOR } from '../audit/audit.ts';
import type { LoginGuard } from '../auth/login-guard.ts';
import { login } from '../auth/login.ts';
import { createSession, deleteSession, isSingleUser, type SessionUser } from '../auth/sessions.ts';
import { inTransaction } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { countUsers, createUser, listLoginUsers } from '../users/users.ts';
import {
  clearSessionCookie,
  clientOf,
  isLoopback,
  sessionOf,
  setSessionCookie,
  type AccessDeps,
} from './access.ts';
import { parseInput } from './validation.ts';

export interface SessionRouteDeps extends AccessDeps {
  loginGuard: LoginGuard;
  /** Dados extras da sessão para o administrador (ex.: lembrete de exportação). */
  adminExtras?: (request: FastifyRequest) => Record<string, unknown>;
}

export interface SessionResponse {
  user: SessionUser | null;
  setup: { needed: boolean; allowedHere: boolean };
  /** Exatamente um usuário ativo: a tela some com a troca de usuário. */
  singleUser: boolean;
  admin?: Record<string, unknown>;
}

const loginBody = z.object({ userId: z.number().int().positive(), pin: z.string().max(10) });
const setupBody = z.object({ name: z.string().max(100), pin: z.string().max(10) });

export function registerSessionRoutes(app: FastifyInstance, deps: SessionRouteDeps): void {
  const db = () => deps.database.current;

  app.get('/api/session', { config: { access: 'public' } }, (request): SessionResponse => {
    const session = sessionOf(request, deps);
    const needed = countUsers(db()) === 0;
    const response: SessionResponse = {
      user: session?.user ?? null,
      setup: { needed, allowedHere: needed && isLoopback(request) },
      singleUser: isSingleUser(db()),
    };
    if (session?.user.role === 'admin' && deps.adminExtras) {
      response.admin = deps.adminExtras(request);
    }
    return response;
  });

  // Lista para os botões da tela de login: só nome, só ativos.
  app.get('/api/session/users', { config: { access: 'public' } }, () => ({
    users: listLoginUsers(db()),
  }));

  // Entrar, ou trocar de usuário (a sessão anterior deste PC é encerrada).
  app.post('/api/session/login', { config: { access: 'public' } }, async (request, reply) => {
    const body = parseInput(loginBody, request.body);
    const previous = sessionOf(request, deps);
    const result = await login(db(), deps.loginGuard, body, clientOf(request), deps.now());
    if (previous !== null) deleteSession(db(), previous.tokenHash);
    setSessionCookie(reply, result.token);
    return { user: result.user };
  });

  app.post('/api/session/logout', { config: { access: 'public' } }, (request, reply) => {
    const session = sessionOf(request, deps);
    if (session !== null) {
      inTransaction(db(), () => {
        deleteSession(db(), session.tokenHash);
        recordAudit(
          db(),
          {
            actor: { userId: session.user.id, name: session.user.name },
            action: 'logout',
            ip: clientOf(request).ip,
          },
          deps.now(),
        );
      });
    }
    clearSessionCookie(reply);
    return { ok: true };
  });

  // Primeiro acesso: sem nenhum usuário, cria o administrador. Só no próprio PC servidor.
  app.post('/api/setup', { config: { access: 'public' } }, async (request, reply) => {
    if (!isLoopback(request)) {
      throw new AppError(
        'SETUP_ONLY_ON_SERVER',
        'O primeiro acesso é feito no computador do servidor.',
        { status: 403 },
      );
    }
    const body = parseInput(setupBody, request.body);
    const client = clientOf(request);
    const user = await createUser(
      db(),
      { name: body.name, role: 'admin', pin: body.pin },
      SYSTEM_ACTOR,
      deps.now(),
      { onlyIfNoUsers: true, action: 'setup_admin_created', ip: client.ip },
    );
    const { token } = createSession(db(), user.id, client, deps.now());
    setSessionCookie(reply, token);
    return { user: { id: user.id, name: user.name, role: user.role } };
  });
}
