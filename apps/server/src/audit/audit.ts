// Auditoria: quem, quando, o quê, em qual registro, detalhes e de
// qual PC. Só inserção; o banco recusa alterar ou apagar (migração 0002).
import type { Database } from '../db/connection.ts';

/** Quem fez: um usuário (nome como era na hora) ou o próprio sistema. */
export interface Actor {
  userId: number | null;
  name: string;
}

export const SYSTEM_ACTOR: Actor = { userId: null, name: 'sistema' };
export const CLI_ACTOR: Actor = { userId: null, name: 'linha de comando' };

export type AuditAction =
  | 'setup_admin_created'
  | 'login'
  | 'login_failed'
  | 'login_locked'
  | 'logout'
  | 'user_created'
  | 'user_updated'
  | 'pin_reset'
  | 'pin_changed'
  | 'pin_change_failed'
  | 'settings_changed'
  | 'backup_created'
  | 'export_downloaded'
  | 'restore_completed'
  | 'category_created'
  | 'category_updated'
  | 'product_created'
  | 'product_updated'
  | 'stock_entry_created'
  | 'stock_entry_reversed'
  | 'stock_adjusted'
  | 'stock_counted'
  | 'cash_opened'
  | 'cash_opening_corrected'
  | 'cash_closed'
  | 'cash_reopened'
  | 'cash_withdrawal'
  | 'cash_supply'
  | 'cash_movement_reversed'
  | 'sale_cancelled'
  | 'sale_returned'
  | 'promotion_created'
  | 'promotion_updated';

export interface AuditInput {
  actor: Actor;
  action: AuditAction;
  entity?: string;
  entityId?: string | number;
  details?: Record<string, unknown>;
  ip?: string | null;
}

export interface AuditEntry {
  id: number;
  at: string;
  userId: number | null;
  actor: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
}

export function recordAudit(db: Database, input: AuditInput, now: Date): void {
  db.prepare(
    'INSERT INTO audit_log (at, user_id, actor, action, entity, entity_id, details, ip) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    now.toISOString(),
    input.actor.userId,
    input.actor.name,
    input.action,
    input.entity ?? null,
    input.entityId === undefined ? null : String(input.entityId),
    input.details === undefined ? null : JSON.stringify(input.details),
    input.ip ?? null,
  );
}

export interface AuditQuery {
  userId?: number;
  /** Inclusivo, ISO-8601. */
  from?: string;
  /** Exclusivo, ISO-8601. */
  to?: string;
  /** Página seguinte: só registros com id menor que este. */
  beforeId?: number;
  limit?: number;
}

interface AuditRow {
  id: number;
  at: string;
  user_id: number | null;
  actor: string;
  action: string;
  entity: string | null;
  entity_id: string | null;
  details: string | null;
  ip: string | null;
}

/** Do mais novo para o mais antigo. */
export function listAudit(db: Database, query: AuditQuery = {}): AuditEntry[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (query.userId !== undefined) {
    where.push('user_id = ?');
    params.push(query.userId);
  }
  if (query.from !== undefined) {
    where.push('at >= ?');
    params.push(query.from);
  }
  if (query.to !== undefined) {
    where.push('at < ?');
    params.push(query.to);
  }
  if (query.beforeId !== undefined) {
    where.push('id < ?');
    params.push(query.beforeId);
  }
  const limit = query.limit ?? 100;
  const sql =
    'SELECT id, at, user_id, actor, action, entity, entity_id, details, ip FROM audit_log' +
    (where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '') +
    ' ORDER BY id DESC LIMIT ?';
  const rows = db.prepare(sql).all(...params, limit) as unknown as AuditRow[];
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    userId: row.user_id,
    actor: row.actor,
    action: row.action,
    entity: row.entity,
    entityId: row.entity_id,
    details: row.details === null ? null : (JSON.parse(row.details) as Record<string, unknown>),
    ip: row.ip,
  }));
}
