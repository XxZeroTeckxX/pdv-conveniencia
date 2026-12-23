// Usuários: administrador e dono. Ninguém é apagado, só desativado; sempre
// sobra pelo menos um administrador ativo; ninguém desativa a si mesmo.
import { isValidPin, normalizeUserName, USER_ROLES, type UserRole } from '@pdv/domain';
import { recordAudit, type Actor, type AuditAction } from '../audit/audit.ts';
import { waitText, type LoginGuard } from '../auth/login-guard.ts';
import { refusedError } from '../auth/login.ts';
import { hashPin, verifyPin } from '../auth/pin.ts';
import { deleteUserSessions } from '../auth/sessions.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';

export interface UserSummary {
  id: number;
  name: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

interface UserRow {
  id: number;
  name: string;
  role: UserRole;
  pin_hash: string;
  active: number;
  created_at: string;
  updated_at: string;
}

const SELECT_USER = 'SELECT id, name, role, pin_hash, active, created_at, updated_at FROM users';

function toSummary(row: UserRow): UserSummary {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listUsers(db: Database): UserSummary[] {
  const rows = db.prepare(`${SELECT_USER} ORDER BY name`).all() as unknown as UserRow[];
  return rows.map(toSummary);
}

/** Para a tela de login: só os ativos, só id e nome. */
export function listLoginUsers(db: Database): { id: number; name: string }[] {
  return db
    .prepare('SELECT id, name FROM users WHERE active = 1 ORDER BY name')
    .all() as unknown as {
    id: number;
    name: string;
  }[];
}

export function countUsers(db: Database): number {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM users').get()?.n);
}

export function getUser(db: Database, id: number): (UserSummary & { pinHash: string }) | null {
  const row = db.prepare(`${SELECT_USER} WHERE id = ?`).get(id) as UserRow | undefined;
  return row === undefined ? null : { ...toSummary(row), pinHash: row.pin_hash };
}

export function findUserByName(db: Database, name: string): UserSummary | null {
  const row = db.prepare(`${SELECT_USER} WHERE name = ?`).get(name.trim()) as UserRow | undefined;
  return row === undefined ? null : toSummary(row);
}

function requireName(name: string): string {
  const normalized = normalizeUserName(name);
  if (normalized === null) {
    throw new AppError('USER_NAME_INVALID', 'Informe um nome de 1 a 40 caracteres.');
  }
  return normalized;
}

function requirePin(pin: string): void {
  if (!isValidPin(pin)) throw new AppError('PIN_INVALID', 'O PIN tem 4 números.');
}

function requireRole(role: string): UserRole {
  if (!(USER_ROLES as readonly string[]).includes(role)) {
    throw new AppError('ROLE_INVALID', 'Papel inválido.');
  }
  return role as UserRole;
}

function assertNameFree(db: Database, name: string, exceptId?: number): void {
  const row = db.prepare('SELECT id FROM users WHERE name = ?').get(name) as
    { id: number } | undefined;
  if (row !== undefined && row.id !== exceptId) {
    throw new AppError('USER_NAME_TAKEN', `Já existe um usuário chamado "${name}".`, {
      status: 409,
    });
  }
}

/** Só os campos públicos: o hash do PIN nunca sai numa resposta. */
function publicUser(user: UserSummary): UserSummary {
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function requireUser(db: Database, id: number): UserSummary & { pinHash: string } {
  const user = getUser(db, id);
  if (user === null) {
    throw new AppError('USER_NOT_FOUND', 'Usuário não encontrado.', { status: 404 });
  }
  return user;
}

export interface NewUser {
  name: string;
  role: string;
  pin: string;
}

export interface CreateUserOptions {
  ip?: string | null;
  /** Primeiro acesso: só cria se ainda não houver nenhum usuário (conferido na transação). */
  onlyIfNoUsers?: boolean;
  action?: AuditAction;
}

export async function createUser(
  db: Database,
  input: NewUser,
  actor: Actor,
  now: Date,
  options: CreateUserOptions = {},
): Promise<UserSummary> {
  const name = requireName(input.name);
  const role = requireRole(input.role);
  requirePin(input.pin);
  const pinHash = await hashPin(input.pin);
  return inTransaction(db, () => {
    if (options.onlyIfNoUsers === true && countUsers(db) > 0) {
      throw new AppError('SETUP_DONE', 'O primeiro administrador já foi criado.', {
        status: 409,
      });
    }
    assertNameFree(db, name);
    const at = now.toISOString();
    const result = db
      .prepare(
        'INSERT INTO users (name, role, pin_hash, active, created_at, updated_at) ' +
          'VALUES (?, ?, ?, 1, ?, ?)',
      )
      .run(name, role, pinHash, at, at);
    const id = Number(result.lastInsertRowid);
    // No primeiro acesso, quem cria é o próprio administrador que nasce agora.
    const who = options.onlyIfNoUsers === true ? { userId: id, name } : actor;
    recordAudit(
      db,
      {
        actor: who,
        action: options.action ?? 'user_created',
        entity: 'user',
        entityId: id,
        details: { name, role },
        ip: options.ip ?? null,
      },
      now,
    );
    return publicUser(requireUser(db, id));
  });
}

export interface UserChanges {
  name?: string | undefined;
  role?: string | undefined;
  active?: boolean | undefined;
}

function otherActiveAdmins(db: Database, exceptId: number): number {
  return Number(
    db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?")
      .get(exceptId)?.n,
  );
}

export function updateUser(
  db: Database,
  id: number,
  changes: UserChanges,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): UserSummary {
  return inTransaction(db, () => {
    const user = requireUser(db, id);
    const next = {
      name: changes.name === undefined ? user.name : requireName(changes.name),
      role: changes.role === undefined ? user.role : requireRole(changes.role),
      active: changes.active ?? user.active,
    };
    if (next.name !== user.name) assertNameFree(db, next.name, id);
    if (actor.userId === id && !next.active) {
      throw new AppError('CANNOT_DEACTIVATE_SELF', 'Você não pode desativar o próprio usuário.');
    }
    const losesAdmin =
      user.role === 'admin' && user.active && (next.role !== 'admin' || !next.active);
    if (losesAdmin && otherActiveAdmins(db, id) === 0) {
      throw new AppError('LAST_ADMIN', 'Tem que sobrar pelo menos um administrador ativo.', {
        status: 409,
      });
    }
    const diff: Record<string, { from: unknown; to: unknown }> = {};
    if (next.name !== user.name) diff.name = { from: user.name, to: next.name };
    if (next.role !== user.role) diff.role = { from: user.role, to: next.role };
    if (next.active !== user.active) diff.active = { from: user.active, to: next.active };
    if (Object.keys(diff).length === 0) return user;

    db.prepare('UPDATE users SET name = ?, role = ?, active = ?, updated_at = ? WHERE id = ?').run(
      next.name,
      next.role,
      next.active ? 1 : 0,
      now.toISOString(),
      id,
    );
    if (!next.active) deleteUserSessions(db, id);
    recordAudit(
      db,
      { actor, action: 'user_updated', entity: 'user', entityId: id, details: diff, ip },
      now,
    );
    return publicUser(requireUser(db, id));
  });
}

/** O administrador redefine o PIN de alguém. As sessões dessa pessoa em outros PCs caem. */
export async function resetPin(
  db: Database,
  id: number,
  newPin: string,
  actor: Actor,
  now: Date,
  options: { ip?: string | null; keepTokenHash?: string } = {},
): Promise<void> {
  requirePin(newPin);
  const pinHash = await hashPin(newPin);
  inTransaction(db, () => {
    requireUser(db, id);
    db.prepare('UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?').run(
      pinHash,
      now.toISOString(),
      id,
    );
    deleteUserSessions(db, id, options.keepTokenHash);
    recordAudit(
      db,
      { actor, action: 'pin_reset', entity: 'user', entityId: id, ip: options.ip ?? null },
      now,
    );
  });
}

/**
 * O próprio usuário troca o PIN, informando o atual. O PIN atual errado conta no mesmo
 * bloqueio do login e fica no registro: quem está com a sessão de outra pessoa não
 * consegue adivinhar o PIN dela por aqui. O que se vê que não serve sem conferir (faltou
 * digitar, o novo igual ao atual) é recusado antes, sem contar como erro.
 */
export async function changeOwnPin(
  db: Database,
  guard: LoginGuard,
  actor: Actor & { userId: number },
  currentPin: string,
  newPin: string,
  now: Date,
  options: { ip?: string | null; keepTokenHash?: string } = {},
): Promise<void> {
  if (!isValidPin(currentPin)) {
    throw new AppError('PIN_INVALID', 'Digite o PIN atual, com 4 números.');
  }
  if (!isValidPin(newPin)) throw new AppError('PIN_INVALID', 'O PIN novo precisa ter 4 números.');
  if (newPin === currentPin) {
    throw new AppError('PIN_UNCHANGED', 'O PIN novo está igual ao atual. Escolha outro.');
  }
  const user = requireUser(db, actor.userId);
  const ip = options.ip ?? null;
  const slot = guard.begin(user.id, ip, now);
  if (!slot.ok) throw refusedError(slot, now);
  let valid: boolean;
  try {
    valid = await verifyPin(currentPin, user.pinHash);
  } catch (error) {
    guard.release(user.id, ip);
    throw error;
  }
  if (!valid) {
    const result = guard.recordFailure(user.id, ip, now);
    recordAudit(
      db,
      { actor, action: 'pin_change_failed', entity: 'user', entityId: user.id, ip },
      now,
    );
    if (result.locked) {
      throw new AppError(
        'LOGIN_LOCKED',
        'O PIN atual está errado. Foram muitos erros: tente de novo em ' +
          `${waitText(result.lockedUntil.getTime() - now.getTime())}.`,
        { status: 429 },
      );
    }
    throw new AppError('PIN_WRONG', 'O PIN atual está errado.');
  }
  guard.recordSuccess(user.id, ip);
  const pinHash = await hashPin(newPin);
  inTransaction(db, () => {
    db.prepare('UPDATE users SET pin_hash = ?, updated_at = ? WHERE id = ?').run(
      pinHash,
      now.toISOString(),
      actor.userId,
    );
    deleteUserSessions(db, actor.userId, options.keepTokenHash);
    recordAudit(
      db,
      {
        actor,
        action: 'pin_changed',
        entity: 'user',
        entityId: actor.userId,
        ip: options.ip ?? null,
      },
      now,
    );
  });
}
