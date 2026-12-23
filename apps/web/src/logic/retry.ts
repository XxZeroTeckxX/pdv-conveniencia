// Carga com nova tentativa: a primeira consulta de uma tela não pode desistir na
// primeira falha (servidor reiniciando, restauração em andamento, rede piscando).

export interface RetryDeps {
  wait: (ms: number) => Promise<void>;
  delayMs: number;
  /** A tela saiu: para de tentar. */
  cancelled: () => boolean;
  onFailure?: (attempt: number, error: unknown) => void;
}

/** Tenta até carregar; devolve `null` se a tela sair antes. */
export async function retryUntilLoaded<T>(
  load: () => Promise<T>,
  deps: RetryDeps,
): Promise<T | null> {
  for (let attempt = 1; !deps.cancelled(); attempt += 1) {
    try {
      return await load();
    } catch (error) {
      if (deps.cancelled()) return null;
      deps.onFailure?.(attempt, error);
      await deps.wait(deps.delayMs);
    }
  }
  return null;
}
