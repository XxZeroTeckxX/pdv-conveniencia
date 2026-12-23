// Enter nos formulários: quem vem da calculadora tecla Enter entre um campo e outro. A tela
// recusava, e o que se digitava a seguir grudava no campo de antes: "Bala 7 Belo0,25",
// "36gelo".
import type { KeyboardEvent } from 'react';
import { goToField } from './select-on-focus.ts';

/** Marca o campo que não se pode esquecer: vazio, o Enter dos anteriores para nele. */
export const enterStops = { 'data-enter-stops': '' } as const;

/** Enter num campo: vai ao próximo que falta. `false` se não falta nenhum: segue o Enter. */
export function enterGoesOn(event: KeyboardEvent<HTMLFormElement>): boolean {
  const { target, currentTarget } = event;
  if (event.key !== 'Enter' || event.defaultPrevented) return false;
  if (!(target instanceof HTMLInputElement)) return false;
  const stops = currentTarget.querySelectorAll<HTMLInputElement>('input[data-enter-stops]');
  const next = Array.from(stops).find(
    (field) =>
      field.value.trim() === '' &&
      (target.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
  if (next === undefined) return false;
  event.preventDefault();
  goToField(next);
  return true;
}
