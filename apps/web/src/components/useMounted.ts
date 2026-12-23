// A resposta do servidor pode chegar depois de a pessoa sair da tela: aí ela não pode levar a
// pessoa para outro lugar nem mexer na tela nova.
import { useEffect, useRef, type RefObject } from 'react';

export function useMounted(): RefObject<boolean> {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
