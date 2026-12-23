// Consulta de saúde do servidor (GET /api/health).

export type Environment = 'development' | 'test' | 'production';

export interface HealthInfo {
  version: string;
  environment: Environment;
  schemaVersion: number;
  serverTime: string;
}

const ENVIRONMENTS: readonly string[] = ['development', 'test', 'production'];

/** Confere a resposta do servidor em vez de confiar nela. */
export function parseHealth(raw: unknown): HealthInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (
    value.status !== 'ok' ||
    typeof value.version !== 'string' ||
    typeof value.environment !== 'string' ||
    !ENVIRONMENTS.includes(value.environment) ||
    typeof value.schemaVersion !== 'number' ||
    typeof value.serverTime !== 'string'
  ) {
    return null;
  }
  return {
    version: value.version,
    environment: value.environment as Environment,
    schemaVersion: value.schemaVersion,
    serverTime: value.serverTime,
  };
}

/** Servidor que não responde nesse tempo conta como fora do ar. */
export const HEALTH_TIMEOUT_MS = 1500;

/** Mensagem de "em manutenção" (restauração em andamento), ou `null` se for outra resposta. */
export function parseMaintenance(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const error = (raw as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return null;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 'MAINTENANCE' && typeof message === 'string' ? message : null;
}

export type HealthResult =
  { kind: 'ok'; health: HealthInfo } | { kind: 'maintenance'; message: string };

/** Consulta a saúde. Servidor fora do ar ou resposta estranha = exceção. */
export async function fetchHealth(): Promise<HealthResult> {
  const response = await fetch('/api/health', {
    cache: 'no-store',
    signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
  });
  const body: unknown = await response.json().catch(() => null);
  if (response.status === 503) {
    const message = parseMaintenance(body);
    if (message !== null) return { kind: 'maintenance', message };
  }
  if (!response.ok) {
    throw new Error(`Servidor respondeu ${String(response.status)}`);
  }
  const health = parseHealth(body);
  if (health === null) {
    throw new Error('Resposta inesperada do servidor');
  }
  return { kind: 'ok', health };
}
