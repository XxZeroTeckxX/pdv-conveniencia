import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import {
  LOCK_MS,
  lockDuration,
  LoginGuard,
  MAX_FAILED_ATTEMPTS,
  MAX_LOCK_MS,
  USER_FAILURES_LIMIT,
  USER_FAILURES_WINDOW_MS,
  waitText,
} from '../src/auth/login-guard.ts';
import { login } from '../src/auth/login.ts';
import { hashPin, verifyPin } from '../src/auth/pin.ts';
import {
  createSession,
  deleteSession,
  findSession,
  hashToken,
  SESSION_IDLE_MS,
} from '../src/auth/sessions.ts';
import { createUser, updateUser } from '../src/users/users.ts';
import { auditActions, freshAppDatabase } from './helpers/app-db.ts';

const T0 = new Date('2026-12-20T21:00:00.000Z');
const later = (ms: number): Date => new Date(T0.getTime() + ms);
const client = { ip: '192.168.10.20', userAgent: 'teste' };

describe('hash do PIN', () => {
  it('scrypt com sal: o mesmo PIN gera hashes diferentes, e só o PIN certo confere', async () => {
    const first = await hashPin('1234');
    const second = await hashPin('1234');
    expect(first).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain('1234');
    expect(await verifyPin('1234', first)).toBe(true);
    expect(await verifyPin('1235', first)).toBe(false);
  });

  it('hash em formato desconhecido nunca confere (e não lança)', async () => {
    for (const stored of [
      '',
      '1234',
      'scrypt$1$2$3',
      'bcrypt$a$b$c$d$e',
      'scrypt$0$8$1$AA==$AA==',
    ]) {
      expect(await verifyPin('1234', stored)).toBe(false);
    }
  });
});

describe('bloqueio por tentativas', () => {
  const CAIXA = '192.168.10.20';
  const OUTRO = '192.168.10.77';

  it('5 erros seguidos no aparelho bloqueiam por 30 s; o próximo bloqueio dura o dobro', () => {
    const guard = new LoginGuard();
    for (let i = 1; i < MAX_FAILED_ATTEMPTS; i += 1) {
      expect(guard.recordFailure(7, CAIXA, T0)).toEqual({
        locked: false,
        left: MAX_FAILED_ATTEMPTS - i,
        nextLockMs: LOCK_MS,
      });
    }
    expect(guard.recordFailure(7, CAIXA, T0)).toEqual({
      locked: true,
      lockedUntil: later(LOCK_MS),
    });
    expect(guard.refusal(7, CAIXA, later(LOCK_MS - 1))).toEqual({
      ok: false,
      reason: 'locked',
      lockedUntil: later(LOCK_MS),
    });
    expect(guard.refusal(8, CAIXA, T0)).toBeNull(); // outro usuário não é afetado
    expect(guard.refusal(7, OUTRO, T0)).toBeNull(); // nem o mesmo usuário noutro aparelho
    expect(guard.refusal(7, CAIXA, later(LOCK_MS))).toBeNull();
    const after = later(LOCK_MS);
    for (let i = 1; i < MAX_FAILED_ATTEMPTS; i += 1) guard.recordFailure(7, CAIXA, after);
    expect(guard.recordFailure(7, CAIXA, after)).toEqual({
      locked: true,
      lockedUntil: new Date(after.getTime() + 2 * LOCK_MS),
    });
  });

  it('um acerto zera a contagem e o tempo do próximo bloqueio', () => {
    const guard = new LoginGuard();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) guard.recordFailure(7, CAIXA, T0);
    guard.recordSuccess(7, CAIXA);
    expect(guard.recordFailure(7, CAIXA, T0)).toEqual({
      locked: false,
      left: 4,
      nextLockMs: LOCK_MS,
    });
  });

  it('a espera dobra até 1 h', () => {
    expect([1, 2, 3, 4, 8, 20].map(lockDuration)).toEqual([
      30_000,
      60_000,
      120_000,
      240_000,
      MAX_LOCK_MS, // 30 s × 2⁷ passaria de 1 h
      MAX_LOCK_MS,
    ]);
    expect([waitText(20_000), waitText(60_000), waitText(150_000), waitText(MAX_LOCK_MS)]).toEqual([
      '20 s',
      '1 min',
      '3 min',
      '1 h',
    ]);
  });

  it('teto geral: com 30 erros na hora, de vários aparelhos, só entra quem já entrou antes', () => {
    const guard = new LoginGuard();
    guard.recordSuccess(7, CAIXA);
    for (let i = 0; i < USER_FAILURES_LIMIT; i += 1) {
      guard.recordFailure(7, `10.0.0.${String(i % 6)}`, T0);
    }
    expect(guard.begin(7, '10.0.0.99', T0)).toMatchObject({ ok: false, reason: 'user-limit' });
    expect(guard.begin(7, CAIXA, T0)).toEqual({ ok: true });
    expect(guard.begin(7, '10.0.0.99', later(60 * 60_000))).toEqual({ ok: true });
  });

  it('relógio acertado para trás: a espera não passa da decidida', () => {
    const guard = new LoginGuard();
    const wrong = later(365 * 24 * 60 * 60_000); // o relógio estava um ano adiantado
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1) guard.recordFailure(7, CAIXA, wrong);
    // Antes, o PIN certo só valia um ano depois ("Tente de novo em 8760 h").
    expect(guard.begin(7, CAIXA, T0)).toEqual({
      ok: false,
      reason: 'locked',
      lockedUntil: later(LOCK_MS),
    });
    expect(guard.begin(7, CAIXA, later(LOCK_MS))).toEqual({ ok: true });
  });

  it('relógio acertado para trás: o teto geral solta em 1 h', () => {
    const guard = new LoginGuard();
    const wrong = later(365 * 24 * 60 * 60_000);
    for (let i = 0; i < USER_FAILURES_LIMIT; i += 1) {
      guard.recordFailure(7, `10.0.0.${String(i % 10)}`, wrong);
    }
    expect(guard.begin(7, CAIXA, T0)).toEqual({
      ok: false,
      reason: 'user-limit',
      lockedUntil: later(USER_FAILURES_WINDOW_MS),
    });
    expect(guard.begin(7, CAIXA, later(USER_FAILURES_WINDOW_MS))).toEqual({ ok: true });
  });

  it('conferências em andamento contam junto com as erradas', () => {
    const guard = new LoginGuard();
    for (let i = 0; i < MAX_FAILED_ATTEMPTS; i += 1)
      expect(guard.begin(7, CAIXA, T0)).toEqual({ ok: true });
    expect(guard.begin(7, CAIXA, T0)).toEqual({ ok: false, reason: 'busy' });
    guard.release(7, CAIXA);
    expect(guard.begin(7, CAIXA, T0)).toEqual({ ok: true });
  });
});

describe('sessões', () => {
  it('sobrevivem no banco, expiram com 12 horas sem uso e o uso renova o prazo', async () => {
    const { db } = freshAppDatabase();
    const user = await createUser(
      db,
      { name: 'Ana', role: 'owner', pin: '1234' },
      SYSTEM_ACTOR,
      T0,
    );
    const { token, tokenHash } = createSession(db, user.id, client, T0);

    // O banco guarda só o hash do token.
    expect(db.prepare('SELECT token_hash FROM auth_sessions').all()).toEqual([
      { token_hash: hashToken(token) },
    ]);
    expect(JSON.stringify(db.prepare('SELECT * FROM auth_sessions').all())).not.toContain(token);

    // Logo depois de criada: sem regravar.
    expect(findSession(db, token, later(30_000))).toEqual({
      tokenHash,
      user: { id: user.id, name: 'Ana', role: 'owner' },
    });
    expect(findSession(db, token, later(SESSION_IDLE_MS - 1000))).toEqual({
      tokenHash,
      user: { id: user.id, name: 'Ana', role: 'owner' },
      renewed: true,
    });
    // Usada perto do fim do prazo: o prazo recomeça a partir dali.
    expect(findSession(db, token, later(2 * SESSION_IDLE_MS - 2000))).not.toBeNull();
    expect(findSession(db, token, later(3 * SESSION_IDLE_MS))).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()).toEqual({ n: 0 });
  });

  it('relógio acertado para trás: o prazo recomeça de agora', async () => {
    const { db } = freshAppDatabase();
    const ana = await createUser(db, { name: 'Ana', role: 'owner', pin: '1234' }, SYSTEM_ACTOR, T0);
    const nextYear = later(365 * 24 * 60 * 60_000);
    const { token } = createSession(db, ana.id, client, nextYear);
    expect(findSession(db, token, T0)).toMatchObject({ renewed: true });
    // Antes, valia até um ano depois, sem ninguém usar.
    expect(findSession(db, token, later(SESSION_IDLE_MS + 1000))).toBeNull();
  });

  it('token desconhecido, vazio ou de usuário desativado não vale; sair apaga a sessão', async () => {
    const { db } = freshAppDatabase();
    const admin = await createUser(
      db,
      { name: 'Admin', role: 'admin', pin: '1111' },
      SYSTEM_ACTOR,
      T0,
    );
    const ana = await createUser(db, { name: 'Ana', role: 'owner', pin: '1234' }, SYSTEM_ACTOR, T0);
    expect(findSession(db, '', T0)).toBeNull();
    expect(findSession(db, 'x'.repeat(200), T0)).toBeNull();
    expect(findSession(db, 'nao-existe', T0)).toBeNull();

    const first = createSession(db, ana.id, client, T0);
    updateUser(db, ana.id, { active: false }, { userId: admin.id, name: 'Admin' }, T0);
    expect(findSession(db, first.token, T0)).toBeNull();

    const second = createSession(db, admin.id, client, T0);
    deleteSession(db, second.tokenHash);
    expect(findSession(db, second.token, T0)).toBeNull();
  });
});

describe('login', () => {
  it('passado o teto geral de erros, a mensagem diz por onde entrar', async () => {
    const { db } = freshAppDatabase();
    const ana = await createUser(db, { name: 'Ana', role: 'owner', pin: '1234' }, SYSTEM_ACTOR, T0);
    const guard = new LoginGuard();
    for (let i = 0; i < USER_FAILURES_LIMIT; i += 1) {
      guard.recordFailure(ana.id, `10.0.0.${String(i % 10)}`, T0);
    }
    await expect(
      login(db, guard, { userId: ana.id, pin: '1234' }, client, later(60_000)),
    ).rejects.toMatchObject({
      code: 'LOGIN_LOCKED',
      message:
        'Muitas tentativas erradas para este usuário. Entre pelo computador onde ele já ' +
        'entrou, ou tente de novo em 59 min.',
    });
  });

  it('PIN certo cria a sessão e fica na auditoria', async () => {
    const { db } = freshAppDatabase();
    const ana = await createUser(db, { name: 'Ana', role: 'owner', pin: '1234' }, SYSTEM_ACTOR, T0);
    const result = await login(db, new LoginGuard(), { userId: ana.id, pin: '1234' }, client, T0);
    expect(result.user).toEqual({ id: ana.id, name: 'Ana', role: 'owner' });
    expect(findSession(db, result.token, T0)?.user.name).toBe('Ana');
    expect(auditActions(db)).toEqual(['user_created', 'login']);
    expect(db.prepare("SELECT ip FROM audit_log WHERE action = 'login'").get()).toEqual({
      ip: '192.168.10.20',
    });
  });

  it('PIN errado avisa quantas tentativas restam; no 5º erro bloqueia, mesmo com o PIN certo depois', async () => {
    const { db } = freshAppDatabase();
    const ana = await createUser(db, { name: 'Ana', role: 'owner', pin: '1234' }, SYSTEM_ACTOR, T0);
    const guard = new LoginGuard();
    const attempt = (pin: string, at = T0) => login(db, guard, { userId: ana.id, pin }, client, at);

    await expect(attempt('0000')).rejects.toMatchObject({
      code: 'PIN_WRONG',
      status: 401,
      message: 'PIN errado. Restam 4 tentativas.',
    });
    for (let i = 0; i < 3; i += 1)
      await expect(attempt('0000')).rejects.toMatchObject({ code: 'PIN_WRONG' });
    await expect(attempt('0000')).rejects.toMatchObject({ code: 'LOGIN_LOCKED', status: 429 });
    await expect(attempt('1234', later(10_000))).rejects.toMatchObject({
      code: 'LOGIN_LOCKED',
      message: 'Muitas tentativas erradas. Tente de novo em 20 s.',
    });
    expect((await attempt('1234', later(LOCK_MS))).user.name).toBe('Ana');
    expect(auditActions(db)).toEqual([
      'user_created',
      ...Array<string>(5).fill('login_failed'),
      'login_locked',
      'login',
    ]);
  });

  it('PIN em formato errado e usuário desativado são recusados sem contar tentativa', async () => {
    const { db } = freshAppDatabase();
    const admin = await createUser(
      db,
      { name: 'Admin', role: 'admin', pin: '1111' },
      SYSTEM_ACTOR,
      T0,
    );
    const ana = await createUser(db, { name: 'Ana', role: 'owner', pin: '1234' }, SYSTEM_ACTOR, T0);
    const guard = new LoginGuard();
    await expect(login(db, guard, { userId: ana.id, pin: '12' }, client, T0)).rejects.toMatchObject(
      { code: 'PIN_INVALID' },
    );
    updateUser(db, ana.id, { active: false }, { userId: admin.id, name: 'Admin' }, T0);
    await expect(
      login(db, guard, { userId: ana.id, pin: '1234' }, client, T0),
    ).rejects.toMatchObject({ code: 'LOGIN_USER_UNAVAILABLE', status: 401 });
    await expect(login(db, guard, { userId: 999, pin: '1234' }, client, T0)).rejects.toMatchObject({
      code: 'LOGIN_USER_UNAVAILABLE',
    });
    expect(auditActions(db)).not.toContain('login_failed');
  });
});
