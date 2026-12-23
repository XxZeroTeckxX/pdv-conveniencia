// Lista com "Mostrar mais". Um pedido por vez: clicar duas vezes não repete linhas. Ao
// voltar para a tela, carrega de novo as páginas que já estavam abertas e volta para o lugar.
import { useCallback, useEffect, useRef, useState } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router';
import { errorText } from '../api/client.ts';
import { useScrollRestore } from './scroll-memory.ts';

export interface ListPage<T> {
  items: T[];
  /** De onde continua; `null` no fim da lista. */
  next: number | null;
  total?: number;
}

export interface PagedList<T> {
  items: T[] | null;
  total: number | null;
  /** Há mais para buscar? */
  more: (() => void) | null;
  error: string | null;
  /** Busca de novo o que está na tela. */
  reload: () => void;
  /** O mesmo, sozinha (useRefresh): sem contar como uso, e calada se não der certo. */
  refresh: () => void;
}

/** Quantas páginas cada lista já visitada tinha (a chave é a do histórico do navegador). */
const loadedPages = new Map<string, number>();

/**
 * `fetchPage` muda quando muda o filtro (useCallback): a lista recomeça, e a resposta atrasada
 * do filtro antigo não vale. A de antes fica na tela até a nova chegar.
 */
export function usePagedList<T>(
  name: string,
  fetchPage: (cursor: number | null, background: boolean) => Promise<ListPage<T>>,
  idOf: (item: T) => number,
  failure: string,
): PagedList<T> {
  const place = `${useLocation().key}|${name}`;
  const back = useNavigationType() === NavigationType.Pop;
  const [firstPages] = useState(() => (back ? (loadedPages.get(place) ?? 1) : 1));
  const [list, setList] = useState<ListPage<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const busy = useRef(false);
  const pages = useRef(firstPages);
  useScrollRestore(list !== null);

  const run = useCallback(
    (start: ListPage<T> | null, count: number, background = false): void => {
      request.current += 1;
      const mine = request.current;
      busy.current = true;
      const step = async (): Promise<void> => {
        let result = start;
        let done = 0;
        do {
          const page = await fetchPage(result === null ? null : result.next, background);
          const known = new Set(result?.items.map(idOf));
          result = {
            ...page,
            items: [
              ...(result?.items ?? []),
              ...page.items.filter((item) => !known.has(idOf(item))),
            ],
          };
          done += 1;
        } while (done < count && result.next !== null);
        if (mine !== request.current) return;
        pages.current = (start === null ? 0 : pages.current) + done;
        setList(result);
        setError(null);
      };
      step()
        .catch((reason: unknown) => {
          if (mine === request.current && !background) setError(errorText(reason, failure));
        })
        .finally(() => {
          if (mine === request.current) busy.current = false;
        });
    },
    [fetchPage, idOf, failure],
  );

  const first = useRef(true);
  useEffect(() => {
    run(null, first.current ? firstPages : 1);
    first.current = false;
    return () => {
      // Saiu ou mudou o filtro: a resposta que ainda vier não vale.
      request.current += 1;
      first.current = true;
    };
  }, [run, firstPages]);

  useEffect(() => {
    if (list !== null) loadedPages.set(place, pages.current);
  }, [place, list]);

  return {
    items: list?.items ?? null,
    total: list?.total ?? null,
    more:
      list === null || list.next === null
        ? null
        : () => {
            if (!busy.current) run(list, 1);
          },
    error,
    reload: useCallback(() => {
      run(null, pages.current);
    }, [run]),
    refresh: useCallback(() => {
      if (!busy.current) run(null, pages.current, true);
    }, [run]),
  };
}
