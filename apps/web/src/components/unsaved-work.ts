// O que a pessoa mudou e ainda não salvou. Enquanto houver:
// - sair da tela pergunta antes (UnsavedWorkGuard);
// - a versão nova do sistema espera para recarregar;
// - a sessão que cai deixa a tela guardada atrás do PIN, em vez de jogar tudo fora.
import { useCallback, useLayoutEffect, useState } from 'react';

const open = new Set<object>();

export function hasUnsavedWork(): boolean {
  return open.size > 0;
}

/** Registra enquanto `dirty`. Devolve como avisar que já foi salvo, antes de trocar de tela. */
export function useUnsavedWork(dirty: boolean): () => void {
  const [work] = useState(() => ({}));
  useLayoutEffect(() => {
    if (!dirty) return undefined;
    open.add(work);
    return () => {
      open.delete(work);
    };
  }, [dirty, work]);
  return useCallback(() => {
    open.delete(work);
  }, [work]);
}
