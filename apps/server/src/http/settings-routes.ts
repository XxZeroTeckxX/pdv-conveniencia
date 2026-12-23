// Configurações (todos os usuários veem; cada um muda o que o papel permite) e o Registro de
// ações (só o administrador, só leitura).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listAudit } from '../audit/audit.ts';
import { editableSettings, readSettings, updateSettings } from '../settings/settings.ts';
import { actorOf, clientOf, requireSession, type AccessDeps } from './access.ts';
import { cursorPage } from './paging.ts';
import { parseInput } from './validation.ts';

const auditQuery = z.object({
  userId: z.coerce.number().int().positive().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  beforeId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

/** O que muda e, de cada chave, o valor que a tela mostrava. */
const settingsBody = z.object({
  changes: z.record(z.string(), z.unknown()),
  from: z.record(z.string(), z.unknown()).optional(),
});

export function registerSettingsRoutes(app: FastifyInstance, deps: AccessDeps): void {
  const db = () => deps.database.current;

  app.get('/api/settings', { config: { access: 'user' } }, (request) => {
    const session = requireSession(request, deps);
    return { settings: readSettings(db()), editable: editableSettings(session.user.role) };
  });

  app.patch('/api/settings', { config: { access: 'user' } }, (request) => {
    const session = requireSession(request, deps);
    const { changes, from } = parseInput(settingsBody, request.body);
    const settings = updateSettings(
      db(),
      changes,
      { ...actorOf(session), role: session.user.role },
      deps.now(),
      { ip: clientOf(request).ip, from },
    );
    return { settings, editable: editableSettings(session.user.role) };
  });

  app.get('/api/audit', { config: { access: 'admin' } }, (request) => {
    const query = parseInput(auditQuery, request.query);
    const limit = query.limit ?? 100;
    const page = cursorPage(limit, (rows) =>
      listAudit(db(), {
        ...(query.userId === undefined ? {} : { userId: query.userId }),
        ...(query.from === undefined ? {} : { from: query.from }),
        ...(query.to === undefined ? {} : { to: query.to }),
        ...(query.beforeId === undefined ? {} : { beforeId: query.beforeId }),
        limit: rows,
      }),
    );
    return { entries: page.items, nextBeforeId: page.nextBeforeId };
  });
}
