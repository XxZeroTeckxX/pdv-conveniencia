// Controle de acesso da API. Toda rota da API diz quem pode usá-la:
// `public` (qualquer um, inclusive sem login), `user` (qualquer usuário logado) ou `admin`.
// Rota sem essa marca é tratada como `admin`: esquecer de marcar nunca abre nada.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Actor } from '../audit/audit.ts';
import {
  findSession,
  SESSION_COOKIE,
  SESSION_IDLE_MS,
  type ClientInfo,
  type CurrentSession,
} from '../auth/sessions.ts';
import type { DatabaseHandle } from '../db/database-handle.ts';
import { AppError } from '../errors.ts';

export type Access = 'public' | 'user' | 'admin';

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access;
  }
}

export interface AccessDeps {
  database: DatabaseHandle;
  now: () => Date;
}

const LOOPBACK = new Set(['127.0.0.1', '::1']);

/** "::ffff:192.168.10.20" → "192.168.10.20". */
export function normalizeIp(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip;
}

export function isLoopback(request: FastifyRequest): boolean {
  return LOOPBACK.has(normalizeIp(request.ip));
}

export function clientOf(request: FastifyRequest): ClientInfo {
  return { ip: normalizeIp(request.ip), userAgent: request.headers['user-agent'] ?? null };
}

const sessionCache = new WeakMap<FastifyRequest, CurrentSession | null>();

/**
 * Consulta automática da tela (o caixa aberto no topo, o catálogo da venda): marcada pela
 * interface com este cabeçalho, não conta como uso da sessão.
 */
export const BACKGROUND_HEADER = 'x-pdv-background';

/** Sessão do cookie desta requisição (consultada uma vez só). */
export function sessionOf(request: FastifyRequest, deps: AccessDeps): CurrentSession | null {
  if (sessionCache.has(request)) return sessionCache.get(request) ?? null;
  const token = request.cookies[SESSION_COOKIE];
  const session =
    token === undefined
      ? null
      : findSession(deps.database.current, token, deps.now(), {
          touch: request.headers[BACKGROUND_HEADER] !== '1',
        });
  sessionCache.set(request, session);
  return session;
}

export function requireSession(request: FastifyRequest, deps: AccessDeps): CurrentSession {
  const session = sessionOf(request, deps);
  if (session === null) {
    throw new AppError('NOT_LOGGED_IN', 'Entre com seu usuário e PIN.', { status: 401 });
  }
  return session;
}

export function actorOf(session: CurrentSession): Actor & { userId: number } {
  return { userId: session.user.id, name: session.user.name };
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
  void reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_IDLE_MS / 1000,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  void reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function registerAccessControl(app: FastifyInstance, deps: AccessDeps): void {
  app.addHook('preHandler', (request, reply, done) => {
    // Pelo padrão da rota, não pela URL: /api/nao-existe cai no curinga da interface e
    // segue para o 404 em JSON.
    const route = request.routeOptions.url;
    if (route === undefined || !route.startsWith('/api') || request.is404) {
      done();
      return;
    }
    const access = request.routeOptions.config.access ?? 'admin';
    if (access === 'public') {
      done();
      return;
    }
    const session = requireSession(request, deps);
    if (session.renewed === true) {
      const token = request.cookies[SESSION_COOKIE];
      if (token !== undefined) setSessionCookie(reply, token);
    }
    if (access === 'admin' && session.user.role !== 'admin') {
      throw new AppError('FORBIDDEN', 'Só o administrador pode fazer isso.', { status: 403 });
    }
    done();
  });
}
