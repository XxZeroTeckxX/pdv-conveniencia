// Foco na tela de venda: o leitor e as teclas do pagamento dependem do campo certo
// estar com o foco. Um clique fora (no Total, na tabela, num espaço vazio) tirava o foco, e a
// leitura seguinte se perdia em silêncio. Agora a tecla de digitar (e as do pagamento) e o
// clique devolvem o foco ao campo da tela, quando ele não está num campo de digitar.

const TYPING = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
/** Botão e link tratam o Enter e o espaço deles. */
const ACTIVATES = new Set(['BUTTON', 'A']);
const PAYMENT_KEYS = new Set(['F6', 'F7', 'F8', 'F9']);

/**
 * Número ou vírgula do teclado numérico com o Num Lock desligado: chega como seta, Home ou
 * Delete. A vírgula de "12,50" tirava um produto da venda, calada.
 */
export function isNumpadOff(event: { key: string; code: string }): boolean {
  return /^Numpad(\d|Decimal)$/.test(event.code) && event.key.length > 1;
}

/** O foco está num campo de digitar (que não deve ser roubado)? */
export function isTypingTag(tagName: string | null | undefined): boolean {
  return TYPING.has((tagName ?? '').toUpperCase());
}

/** A tecla, com o foco onde está, deve voltar ao campo da tela? */
export function shouldReclaimFocus(
  event: { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean },
  activeTagName: string | null | undefined,
): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  const tag = (activeTagName ?? '').toUpperCase();
  if (TYPING.has(tag)) return false;
  const onActivator = ACTIVATES.has(tag);
  if (event.key === ' ' || event.key === 'Enter') return !onActivator;
  if (event.key.length === 1 || event.key === 'Backspace') return true;
  return PAYMENT_KEYS.has(event.key) && !onActivator;
}
