// Sessões de login. O navegador guarda um token aleatório
// num cookie HttpOnly; o banco guarda só o SHA-256 dele. A sessão vale até sair, trocar de
// usuário ou ficar sem uso (12 horas; o administrador, 30 minutos quando há outro usuário
// ativo), e sobrevive a um reinício do servidor. As consultas automáticas das
// telas não contam como uso.
import { createHash, randomBytes } from 'node:crypto';
import type { UserRole } from '@pdv/domain';
import type { Database } from '../db/connection.ts';

export const SESSION_COOKIE = 'pdv_sessao';
export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
/**
 * Com outro usuário ativo, o administrador sai sozinho depois de 30 minutos sem uso (resposta
 * do usuário): uma sessão de administrador esquecida no caixa não dá a quem vem
 * depois o poder de restaurar backup ou mexer nos usuários.
 */
export const ADMIN_SESSION_IDLE_MS = 30 * 60 * 1000;

/**
 * Usuário único: exatamente um usuário ativo, que é o administrador (sempre sobra um
 * administrador ativo). Aí não há "quem vem depois" com outro acesso: a sessão dele vale as
 * mesmas 12 horas dos donos, a entrada vai direto ao PIN e a troca de usuário some.
 */
export function isSingleUser(db: Database): boolean {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM users WHERE active = 1').get()?.n) === 1;
}

/** Tempo sem uso até a sessão cair, pelo papel e por haver ou não outro usuário ativo. */
export function sessionIdleMs(role: UserRole, singleUser: boolean): number {
  return role === 'admin' && !singleUser ? ADMIN_SESSION_IDLE_MS : SESSION_IDLE_MS;
}
/** Só regrava o "visto por último" depois de 1 minuto: menos escrita no banco. */
const TOUCH_AFTER_MS = 60_000;

export interface SessionUser {
  id: number;
  name: string;
  role: UserRole;
}

export interface CurrentSession {
  tokenHash: string;
  user: SessionUser;
  /** O prazo foi renovado agora: a API reenvia o cookie com mais 12 horas. */
  renewed?: boolean;
}

export interface ClientInfo {
  ip: string | null;
  userAgent: string | null;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createSession(
  db: Database,
  userId: number,
  client: ClientInfo,
  now: Date,
): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const at = now.toISOString();
  db.prepare(
    'INSERT INTO auth_sessions (token_hash, user_id, created_at, last_seen_at, ip, user_agent) ' +
      'VALUES (?, ?, ?, ?, ?, ?)',
  ).run(tokenHash, userId, at, at, client.ip, client.userAgent?.slice(0, 300) ?? null);
  return { token, tokenHash };
}

interface SessionRow {
  last_seen_at: string;
  id: number;
  name: string;
  role: UserRole;
  active: number;
}

/**
 * Sessão válida do token, ou `null` (expirada, de usuário desativado ou inexistente). Com
 * `touch: false` (consulta automática da tela), confere sem renovar o prazo.
 */
export function findSession(
  db: Database,
  token: string,
  now: Date,
  options: { touch?: boolean } = {},
): CurrentSession | null {
  if (token.length === 0 || token.length > 100) return null;
  const tokenHash = hashToken(token);
  const row = db
    .prepare(
      'SELECT s.last_seen_at, u.id, u.name, u.role, u.active FROM auth_sessions s ' +
        'JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
    )
    .get(tokenHash) as SessionRow | undefined;
  if (row === undefined) return null;
  const idle = now.getTime() - Date.parse(row.last_seen_at);
  // Só o administrador depende de haver outro usuário: a contagem fica fora das outras.
  const limit = sessionIdleMs(row.role, row.role === 'admin' && isSingleUser(db));
  if (row.active !== 1 || idle > limit) {
    deleteSession(db, tokenHash);
    return null;
  }
  const user = { id: row.id, name: row.name, role: row.role };
  // "Visto" no futuro é o relógio acertado para trás: volta para agora. Sem isso, a sessão
  // esquecida valia até o relógio chegar lá.
  if (options.touch !== false && Math.abs(idle) > TOUCH_AFTER_MS) {
    db.prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE token_hash = ?').run(
      now.toISOString(),
      tokenHash,
    );
    return { tokenHash, user, renewed: true };
  }
  return { tokenHash, user };
}

export function deleteSession(db: Database, tokenHash: string): void {
  db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
}

/** Encerra as sessões do usuário, menos a indicada (a de quem está fazendo a mudança). */
export function deleteUserSessions(db: Database, userId: number, exceptTokenHash?: string): void {
  db.prepare('DELETE FROM auth_sessions WHERE user_id = ? AND token_hash <> ?').run(
    userId,
    exceptTokenHash ?? '',
  );
}

export function deleteAllSessions(db: Database): void {
  db.exec('DELETE FROM auth_sessions');
}

export function pruneExpiredSessions(db: Database, now: Date): void {
  const limit = new Date(now.getTime() - SESSION_IDLE_MS).toISOString();
  db.prepare('DELETE FROM auth_sessions WHERE last_seen_at < ?').run(limit);
}
