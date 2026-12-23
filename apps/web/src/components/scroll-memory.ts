// O lugar da lista: abrir um item e voltar mostra a lista onde ela estava, com as
// linhas que já tinham sido carregadas. Tela nova, pelo menu ou por um link, começa do alto.
import { useLayoutEffect } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router';

/** Altura em que cada tela visitada ficou (a chave é a do histórico do navegador). */
const positions = new Map<string, number>();
/** Para onde rolar quando a lista da tela a que se voltou terminar de carregar. */
let pending: { key: string; top: number } | null = null;

/** Fica na moldura das telas: guarda e zera a rolagem a cada troca de tela. */
export function useScrollMemory(): void {
  const { key, pathname } = useLocation();
  const back = useNavigationType() === NavigationType.Pop;

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  useLayoutEffect(() => {
    const top = positions.get(key);
    pending = back && top !== undefined && top > 0 ? { key, top } : null;
    const save = (): void => {
      positions.set(key, window.scrollY);
    };
    save();
    window.addEventListener('scroll', save, { passive: true });
    return () => {
      window.removeEventListener('scroll', save);
    };
  }, [key, back]);
}

/** Na tela com a lista: quando as linhas estiverem na tela, volta para o lugar. */
export function useScrollRestore(ready: boolean): void {
  const { key } = useLocation();
  useLayoutEffect(() => {
    if (!ready || pending?.key !== key) return;
    window.scrollTo(0, pending.top);
    pending = null;
  }, [ready, key]);
}
