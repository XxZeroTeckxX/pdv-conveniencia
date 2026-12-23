// Laço de conexão do app do caixa: procura o servidor até carregar a página dele e, enquanto
// isso, mostra a tela de sem conexão. Sem Electron aqui, para dar para testar.

export interface ConnectionLoop {
  /** A janela foi fechada: para de tentar. */
  isDestroyed(): boolean;
  /**
   * Uma tentativa: procura o servidor e carrega a página dele (`true`), ou mostra a tela de
   * sem conexão (`false`).
   */
  tryOnce(attempt: number): Promise<boolean>;
  /** Mostra a tela de sem conexão depois de um erro inesperado na tentativa. */
  showOffline(attempt: number, problem: string): Promise<void>;
  sleep(): Promise<void>;
}

/**
 * Devolve `true` quando a página do servidor carregou; `false` se a janela fechou antes.
 *
 * Um erro numa tentativa (ex.: o servidor respondeu à sonda e reiniciou antes de a página
 * carregar) não encerra o laço: mostra a tela de sem conexão e tenta de novo. Antes,
 * o erro saía do laço e a janela ficava numa página de erro em branco, sem reconectar.
 */
export async function runConnectionLoop(loop: ConnectionLoop): Promise<boolean> {
  for (let attempt = 1; !loop.isDestroyed(); attempt += 1) {
    try {
      if (await loop.tryOnce(attempt)) return true;
    } catch (error) {
      try {
        await loop.showOffline(attempt, error instanceof Error ? error.message : String(error));
      } catch {
        // Nem a tela de sem conexão abriu: a próxima tentativa mostra de novo.
      }
    }
    await loop.sleep();
  }
  return false;
}
