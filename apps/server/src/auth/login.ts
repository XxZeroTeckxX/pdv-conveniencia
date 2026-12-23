// Login por usuário e PIN: confere o bloqueio (por usuário e aparelho), o PIN
// e cria a sessão. Cada tentativa errada e cada bloqueio ficam na auditoria.
import { isValidPin } from '@pdv/domain';
import { recordAudit } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { getUser } from '../users/users.ts';
import { waitText, type BeginResult, type LoginGuard } from './login-guard.ts';
import { verifyPin } from './pin.ts';
import {
  createSession,
  pruneExpiredSessions,
  type ClientInfo,
  type SessionUser,
} from './sessions.ts';

export interface LoginInput {
  userId: number;
  pin: string;
}

export interface LoginResult {
  token: string;
  tokenHash: string;
  user: SessionUser;
}

/** Conferência recusada antes de olhar o PIN. */
export function refusedError(result: Exclude<BeginResult, { ok: true }>, now: Date): AppError {
  const locked = (message: string): AppError =>
    new AppError('LOGIN_LOCKED', message, { status: 429 });
  if (result.reason === 'busy') {
    return locked('Muitas tentativas ao mesmo tempo. Espere alguns segundos e tente de novo.');
  }
  const wait = waitText(result.lockedUntil.getTime() - now.getTime());
  return locked(
    result.reason === 'locked'
      ? `Muitas tentativas erradas. Tente de novo em ${wait}.`
      : 'Muitas tentativas erradas para este usuário. Entre pelo computador onde ele já entrou, ' +
          `ou tente de novo em ${wait}.`,
  );
}

export async function login(
  db: Database,
  guard: LoginGuard,
  input: LoginInput,
  client: ClientInfo,
  now: Date,
): Promise<LoginResult> {
  const user = getUser(db, input.userId);
  if (user === null || !user.active) {
    throw new AppError('LOGIN_USER_UNAVAILABLE', 'Esse usuário não entra mais no sistema.', {
      status: 401,
    });
  }
  const refusal = guard.refusal(user.id, client.ip, now);
  if (refusal !== null) throw refusedError(refusal, now);
  if (!isValidPin(input.pin)) {
    throw new AppError('PIN_INVALID', 'O PIN tem 4 números.');
  }
  const actor = { userId: user.id, name: user.name };
  // A reserva conta esta conferência antes do `await`.
  const slot = guard.begin(user.id, client.ip, now);
  if (!slot.ok) throw refusedError(slot, now);
  let valid: boolean;
  try {
    valid = await verifyPin(input.pin, user.pinHash);
  } catch (error) {
    guard.release(user.id, client.ip);
    throw error;
  }
  if (!valid) {
    const result = guard.recordFailure(user.id, client.ip, now);
    recordAudit(db, { actor, action: 'login_failed', ip: client.ip }, now);
    if (result.locked) {
      recordAudit(db, { actor, action: 'login_locked', ip: client.ip }, now);
      throw new AppError(
        'LOGIN_LOCKED',
        `PIN errado muitas vezes. Tente de novo em ` +
          `${waitText(result.lockedUntil.getTime() - now.getTime())}.`,
        { status: 429 },
      );
    }
    throw new AppError(
      'PIN_WRONG',
      result.left === 1
        ? `PIN errado. Se errar de novo, vai ter que esperar ${waitText(result.nextLockMs)}.`
        : `PIN errado. Restam ${String(result.left)} tentativas.`,
      { status: 401 },
    );
  }
  guard.recordSuccess(user.id, client.ip);
  return inTransaction(db, () => {
    pruneExpiredSessions(db, now);
    const { token, tokenHash } = createSession(db, user.id, client, now);
    recordAudit(db, { actor, action: 'login', ip: client.ip }, now);
    return { token, tokenHash, user: { id: user.id, name: user.name, role: user.role } };
  });
}
