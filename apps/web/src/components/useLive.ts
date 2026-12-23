// Dados que se mantêm em dia. Início e Relatórios ficavam com os valores de quando abriram, nem
// clicando de novo no menu mudavam; e, sem rede, o Início vinha em branco, sem dizer nada
// nem tentar de novo.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { ApiError, errorText } from '../api/client.ts';
import { useRefresh } from './useRefresh.ts';

/** De quanto em quanto tempo tenta sozinho, enquanto o servidor não responde. */
const RETRY_MS = 3000;

export interface Live<T> {
  /** O último que chegou; continua na tela enquanto o próximo não vem. */
  data: T | null;
  error: string | null;
  reload: () => void;
}

interface Shown<T> {
  load: (background: boolean) => Promise<T>;
  data: T | null;
  error: { text: string; retry: boolean } | null;
}

/** Sem conexão, sem resposta ou em manutenção: é só esperar. */
function willPass(reason: unknown): boolean {
  return reason instanceof ApiError && (reason.status === 0 || reason.status === 503);
}

/**
 * Busca ao abrir, ao clicar de novo no mesmo lugar, a cada minuto e ao voltar para a janela.
 * `load` muda (useCallback) quando muda o que buscar: a resposta do pedido antigo não vale.
 */
export function useLive<T>(load: (background: boolean) => Promise<T>, failure: string): Live<T> {
  const { key } = useLocation();
  const [state, setState] = useState<Shown<T>>({ load, data: null, error: null });
  const request = useRef(0);
  const busy = useRef(false);

  const run = useCallback(
    (background: boolean): void => {
      request.current += 1;
      const mine = request.current;
      busy.current = true;
      load(background)
        .then((data) => {
          if (mine === request.current) setState({ load, data, error: null });
        })
        .catch((reason: unknown) => {
          if (mine !== request.current) return;
          setState((shown) => {
            const now = shown.load === load ? shown : { load, data: null, error: null };
            // Atualizando sozinha, não conseguir não muda o que já está na tela.
            if (background && (now.data !== null || now.error !== null)) return now;
            const error = { text: errorText(reason, failure), retry: willPass(reason) };
            return { ...now, error };
          });
        })
        .finally(() => {
          if (mine === request.current) busy.current = false;
        });
    },
    [load, failure],
  );
  const alone = useCallback((): void => {
    if (!busy.current) run(true);
  }, [run]);

  useEffect(() => {
    run(false);
    return () => {
      request.current += 1;
      busy.current = false;
    };
  }, [run, key]);
  useRefresh(alone);

  const shown = state.load === load ? state : null;
  const retrying = shown?.error?.retry === true;
  useEffect(() => {
    if (!retrying) return undefined;
    const timer = window.setInterval(alone, RETRY_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [retrying, alone]);

  return {
    data: shown?.data ?? null,
    error: shown?.error?.text ?? null,
    reload: useCallback(() => {
      // O aviso sai enquanto tenta: sem isso, o clique no botão parecia não fazer nada.
      setState((current) => ({ ...current, error: null }));
      run(false);
    }, [run]),
  };
}
