// Bloqueio por tentativas: conta por
// usuário e por aparelho (o IP de onde vem o pedido).
// - 5 PINs errados seguidos no mesmo aparelho bloqueiam aquele usuário naquele aparelho: 30 s
//   na primeira vez e o dobro a cada novo bloqueio (1 min, 2, 4…), até 1 h. Acertar zera.
//   Com 30 s fixos, um aparelho na rede descobria um PIN de 4 dígitos numa noite.
// - Erros vindos de um aparelho não trancam o usuário nos outros: ninguém na rede consegue
//   deixar os donos de fora do caixa.
// - Teto geral: com 30 erros do usuário na última hora, de qualquer aparelho, só entram os
//   aparelhos onde ele já entrou com sucesso (o caixa continua; trocar de IP para tentar mais
//   não adianta).
// - As conferências em andamento contam junto com as erradas.
// - A espera nunca é maior que a decidida, mesmo com o relógio do PC acertado para trás: o PIN
//   certo era recusado por dias ou meses, até o relógio chegar de novo na hora marcada.
// Fica na memória do servidor: um reinício zera a contagem.

export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MS = 30_000;
export const MAX_LOCK_MS = 60 * 60_000;
export const USER_FAILURES_LIMIT = 30;
export const USER_FAILURES_WINDOW_MS = 60 * 60_000;

interface Attempts {
  failures: number;
  /** Quantos bloqueios já houve desde o último acerto (cada um dura o dobro). */
  locks: number;
  lockedUntil: number;
  /** Conferências de PIN começadas e ainda não terminadas. */
  inFlight: number;
}

export type FailureResult =
  { locked: true; lockedUntil: Date } | { locked: false; left: number; nextLockMs: number };

/** Recusado, com a hora em que volta a poder tentar. */
export interface Refusal {
  ok: false;
  reason: 'locked' | 'user-limit';
  lockedUntil: Date;
}

export type BeginResult = { ok: true } | Refusal | { ok: false; reason: 'busy' };

/** Duração do n-ésimo bloqueio: 30 s, 1 min, 2, 4… até 1 h. */
export function lockDuration(lockNumber: number): number {
  return Math.min(LOCK_MS * 2 ** Math.max(0, lockNumber - 1), MAX_LOCK_MS);
}

/** Quando o bloqueio acaba; 0 se já acabou. Nunca além da duração dele, contada de agora. */
function lockEnd({ locks, lockedUntil }: Attempts, now: Date): number {
  if (lockedUntil <= now.getTime()) return 0;
  return Math.min(lockedUntil, now.getTime() + lockDuration(locks));
}

export class LoginGuard {
  readonly #byDevice = new Map<string, Attempts>();
  readonly #userFailures = new Map<number, number[]>();
  readonly #knownDevices = new Map<number, Set<string>>();

  #key(userId: number, ip: string | null): string {
    return `${String(userId)}|${ip ?? '?'}`;
  }

  #attempts(userId: number, ip: string | null, now: Date): Attempts {
    const key = this.#key(userId, ip);
    const attempts = this.#byDevice.get(key) ?? {
      failures: 0,
      locks: 0,
      lockedUntil: 0,
      inFlight: 0,
    };
    attempts.lockedUntil = lockEnd(attempts, now);
    this.#byDevice.set(key, attempts);
    return attempts;
  }

  /**
   * Erros do usuário na última hora, de qualquer aparelho (os mais antigos saem). Um erro "no
   * futuro" (relógio acertado para trás) passa a contar de agora.
   */
  #recentFailures(userId: number, now: Date): number[] {
    const since = now.getTime() - USER_FAILURES_WINDOW_MS;
    const recent = (this.#userFailures.get(userId) ?? [])
      .filter((at) => at > since)
      .map((at) => Math.min(at, now.getTime()));
    this.#userFailures.set(userId, recent);
    return recent;
  }

  /** Teto geral atingido para este aparelho: até quando; `null` se pode tentar. */
  #userLimit(userId: number, ip: string | null, now: Date): Date | null {
    if (ip !== null && this.#knownDevices.get(userId)?.has(ip) === true) return null;
    const recent = this.#recentFailures(userId, now);
    if (recent.length < USER_FAILURES_LIMIT) return null;
    // Volta a valer quando o erro que passou do teto sair da janela de 1 h.
    const oldestCounted = recent[recent.length - USER_FAILURES_LIMIT] ?? now.getTime();
    return new Date(oldestCounted + USER_FAILURES_WINDOW_MS);
  }

  /** Por que o usuário não pode tentar agora neste aparelho; `null` se pode. */
  refusal(userId: number, ip: string | null, now: Date): Refusal | null {
    const attempts = this.#attempts(userId, ip, now);
    if (attempts.lockedUntil > 0) {
      return { ok: false, reason: 'locked', lockedUntil: new Date(attempts.lockedUntil) };
    }
    const limit = this.#userLimit(userId, ip, now);
    return limit === null ? null : { ok: false, reason: 'user-limit', lockedUntil: limit };
  }

  /**
   * Reserva uma conferência de PIN. Recusa se bloqueado, se o teto geral vale para este
   * aparelho, ou se as erradas mais as que estão sendo conferidas já chegam ao limite
   * (ninguém digita dois PINs ao mesmo tempo).
   */
  begin(userId: number, ip: string | null, now: Date): BeginResult {
    const refusal = this.refusal(userId, ip, now);
    if (refusal !== null) return refusal;
    const attempts = this.#attempts(userId, ip, now);
    if (attempts.failures + attempts.inFlight >= MAX_FAILED_ATTEMPTS) {
      return { ok: false, reason: 'busy' };
    }
    attempts.inFlight += 1;
    return { ok: true };
  }

  /** Conferência que terminou com erro do próprio servidor: só libera a reserva. */
  release(userId: number, ip: string | null): void {
    const attempts = this.#byDevice.get(this.#key(userId, ip));
    if (attempts === undefined) return;
    attempts.inFlight = Math.max(0, attempts.inFlight - 1);
  }

  recordFailure(userId: number, ip: string | null, now: Date): FailureResult {
    const attempts = this.#attempts(userId, ip, now);
    attempts.inFlight = Math.max(0, attempts.inFlight - 1);
    attempts.failures += 1;
    this.#recentFailures(userId, now).push(now.getTime());
    if (attempts.failures >= MAX_FAILED_ATTEMPTS) {
      attempts.locks += 1;
      attempts.failures = 0;
      attempts.lockedUntil = now.getTime() + lockDuration(attempts.locks);
      return { locked: true, lockedUntil: new Date(attempts.lockedUntil) };
    }
    return {
      locked: false,
      left: MAX_FAILED_ATTEMPTS - attempts.failures,
      nextLockMs: lockDuration(attempts.locks + 1),
    };
  }

  /** Acerto: zera o aparelho e o guarda como conhecido do usuário (vale no teto geral). */
  recordSuccess(userId: number, ip: string | null): void {
    const key = this.#key(userId, ip);
    const inFlight = Math.max(0, (this.#byDevice.get(key)?.inFlight ?? 1) - 1);
    if (inFlight === 0) this.#byDevice.delete(key);
    else this.#byDevice.set(key, { failures: 0, locks: 0, lockedUntil: 0, inFlight });
    if (ip !== null) {
      const known = this.#knownDevices.get(userId) ?? new Set<string>();
      known.add(ip);
      this.#knownDevices.set(userId, known);
    }
  }
}

/** "30 s", "2 min", "1 h" (para as mensagens). */
export function waitText(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${String(seconds)} s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${String(minutes)} min`;
  return `${String(Math.ceil(minutes / 60))} h`;
}
