// Mantém a tela em dia. Ela ficava como estava ao abrir: aberta de um dia para o outro,
// dizia "Vence hoje" do que já venceu, e o que outro computador mudou não aparecia. Agora busca
// de novo a cada minuto, com a tela à vista, e ao voltar para ela.
import { useEffect, useEffectEvent } from 'react';

const REFRESH_MS = 60_000;

/** `reload` deve pedir com `background`: atualizar sozinha não é a pessoa usando. */
export function useRefresh(reload: () => void): void {
  const run = useEffectEvent(reload);
  useEffect(() => {
    let last = Date.now();
    const refresh = (): void => {
      if (document.visibilityState !== 'visible') return;
      last = Date.now();
      run();
    };
    // Trocar de janela várias vezes seguidas não faz um pedido por troca.
    const back = (): void => {
      if (Date.now() - last > 2000) refresh();
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);
}
