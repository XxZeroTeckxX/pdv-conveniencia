// Os nomes de quem entra no sistema, para a tela do PIN e a troca de usuário. Consultados uma vez
// só, uma falha na hora de abrir deixava a tela sem teclado e sem saída, e quem era
// criado no outro computador não aparecia: o PIN dele contava erro para o outro.
import { useEffect, useState } from 'react';
import { apiGet, errorText } from '../api/client.ts';
import type { LoginUser } from '../api/types.ts';
import { retryUntilLoaded } from '../logic/retry.ts';
import { useRefresh } from './useRefresh.ts';

const RETRY_MS = 3000;

export interface LoginUsers {
  /** `null` enquanto não carregou. */
  users: readonly LoginUser[] | null;
  error: string | null;
}

export function useLoginUsers(): LoginUsers {
  const [users, setUsers] = useState<readonly LoginUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void retryUntilLoaded(() => apiGet<{ users: LoginUser[] }>('/api/session/users'), {
      wait: (ms) =>
        new Promise((resolve) => {
          window.setTimeout(resolve, ms);
        }),
      delayMs: RETRY_MS,
      cancelled: () => cancelled,
      onFailure: (_attempt, reason) => {
        setError(errorText(reason, 'Não consegui carregar os nomes.'));
      },
    }).then((response) => {
      if (response === null || cancelled) return;
      setError(null);
      // A mesma lista continua sendo a mesma: um PIN pela metade não se perde.
      setUsers((now) =>
        JSON.stringify(now) === JSON.stringify(response.users) ? now : response.users,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [turn]);
  useRefresh(() => {
    setTurn((current) => current + 1);
  });

  return { users, error };
}
