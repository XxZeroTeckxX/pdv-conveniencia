// Clique duplo. O 1º clique já faz: abre a página, fecha a janela, tira a linha. O 2º,
// uma fração de segundo depois e no mesmo ponto, caía no que apareceu ali: marcava "Fora de
// linha" no produto que acabou de abrir, tirava outro código, abria uma venda antiga. Aqui o 2º
// só vale se for no mesmo botão, link ou campo do 1º. O mesmo para o Enter segurado, que o
// teclado repete e que apertaria o botão da tela seguinte, e para as teclas F.
import { useEffect } from 'react';

/** Teclas que fazem alguma coisa: seguradas, valem uma vez só. */
const ONCE = /^(?:Enter|Escape|F\d{1,2})$/;

const CONTROL =
  'a[href], button, input, select, textarea, summary, label, [role="option"], [role="tab"]';

/** O botão, link ou campo que recebe o clique (o rótulo vale pelo campo dele). */
function controlAt(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  const found = target.closest(CONTROL);
  return found?.closest('label')?.control ?? found;
}

export function useClickGuard(): void {
  useEffect(() => {
    let previous: Element | null = null;
    let blocked = false;
    const stop = (event: Event): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onDown = (event: MouseEvent): void => {
      const now = controlAt(event.target);
      // `detail` é a contagem de cliques do Windows: 2 no segundo de um clique duplo.
      blocked = event.detail > 1 && previous !== null && now !== previous;
      previous = now;
      if (blocked) stop(event);
    };
    const onClick = (event: MouseEvent): void => {
      // (`detail` 0 é clique pelo teclado.)
      if (blocked && event.detail > 0) stop(event);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (!event.repeat || !ONCE.test(event.key)) return;
      if (event.key === 'Enter' && event.target instanceof HTMLTextAreaElement) return;
      stop(event);
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);
}
