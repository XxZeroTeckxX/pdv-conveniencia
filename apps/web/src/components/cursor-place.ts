// Onde está o cursor na hora de uma leitura: com o servidor lento, a resposta chega
// depois que a pessoa foi para outro campo, e o cursor não pode sair de lá.
export interface CursorPlace {
  element: Element | null;
  value: string | null;
}

export function cursorPlace(): CursorPlace {
  const element = document.activeElement;
  return { element, value: element instanceof HTMLInputElement ? element.value : null };
}

/** A pessoa já foi para outro campo, ou já digita neste? */
export function cursorMoved(from: CursorPlace): boolean {
  const now = cursorPlace();
  if (now.element === document.body) return false;
  return now.element !== from.element || now.value !== from.value;
}
