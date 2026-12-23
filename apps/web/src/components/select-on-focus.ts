// Campo de número que se preenche por cima: ao entrar nele, por Tab, Enter ou clique, o que
// está escrito vem selecionado. Clicar na Quantidade "1" e digitar 24 dava 124.
import type { FocusEvent, MouseEvent } from 'react';

/** Dois cliques seguidos, mesmo devagar, ainda são entrar no campo; depois, é para emendar. */
const SLOW_CLICKS_MS = 1000;

/** O último clique que deixou tudo selecionado. */
let clicked: { field: HTMLInputElement; at: number } | null = null;

const allSelected = (field: HTMLInputElement): boolean =>
  field.value !== '' && field.selectionStart === 0 && field.selectionEnd === field.value.length;

export const selectOnFocus = {
  onFocus: (event: FocusEvent<HTMLInputElement>): void => {
    clicked = null;
    event.currentTarget.select();
  },
  // O clique põe o cursor no lugar do ponteiro depois do foco: no primeiro, seleciona. Vale
  // também para o campo que já veio com o cursor, da tela que abriu, do Enter ou do erro:
  // clicar no troco "100,00" e digitar 80 abria o caixa com R$ 80.100,00.
  onMouseDown: (event: MouseEvent<HTMLInputElement>): void => {
    const field = event.currentTarget;
    if (event.button !== 0) return;
    const inside = document.activeElement === field;
    const editing =
      !allSelected(field) ||
      (clicked?.field === field && event.timeStamp - clicked.at > SLOW_CLICKS_MS);
    if (inside && editing) return;
    event.preventDefault();
    if (!inside) field.focus();
    clicked = { field, at: event.timeStamp };
  },
};

/** Leva a pessoa ao campo que precisa dela, com o que está escrito nele selecionado. */
export function goToField(field: HTMLInputElement | null | undefined): void {
  field?.focus();
  field?.select();
}

/** O mesmo, pelo nome do campo na tela (`data-field`): o erro leva até ele. */
export function goToNamedField(name: string): void {
  goToField(document.querySelector<HTMLInputElement>(`[data-field="${name}"]`));
}
