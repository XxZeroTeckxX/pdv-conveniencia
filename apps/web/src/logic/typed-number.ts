// Números inteiros digitados (quantidade, unidades, dias). O leitor manda o código de barras
// para onde o cursor estiver, e 13 algarismos não são quantidade: sem limite, a conta
// estourava no meio do desenho e a tela ficava em branco.
import { formatBRL, MILLI_PER_UNIT, parseBRL } from '@pdv/domain';

const WHOLE = /^\d{1,6}$/;
/** Milhar não começa por zero. */
const WITH_THOUSANDS = /^[1-9]\d{0,2}\.\d{3}$/;

/** O maior inteiro que os campos aceitam. */
export const MAX_TYPED_WHOLE = 999_999;

/** "12" → 12; "1.000" → 1000; `null` se não for um inteiro sem sinal de até 6 algarismos. */
export function typedWhole(text: string): number | null {
  const trimmed = text.trim();
  if (WHOLE.test(trimmed)) return Number(trimmed);
  return WITH_THOUSANDS.test(trimmed) ? Number(trimmed.replace('.', '')) : null;
}

/** Inteiro, com ou sem os pontos do milhar, mas maior do que uma quantidade pode ser. */
const TOO_BIG = /^(\d{7,}|[1-9]\d{0,2}(\.\d{3}){2,})$/;

export function isTooBig(text: string): boolean {
  return TOO_BIG.test(text.trim());
}

/** O que há de errado com o número digitado: `ask` se falta; demais; ou que não é inteiro. */
export function wholeProblem(text: string, ask: string): string | null {
  const typed = text.trim();
  if (typed === '') return ask;
  if (typedWhole(typed) !== null) return null;
  return isTooBig(typed)
    ? `"${typed}" é demais. Confira o número.`
    : `"${typed}" não é um número inteiro.`;
}

/** Um valor em reais bem escrito, de seis algarismos para cima. */
const MANY_REAIS = /^(\d{6,}|[1-9]\d{0,2}(\.\d{3})+)(,\d{0,4})?$/;

/** Bem escrito, mas acima do que a tela aceita: "não entendi" não diria o motivo. */
export function isTooMuchMoney(text: string): boolean {
  return MANY_REAIS.test(text.trim().replace(/^R\$\s*/i, ''));
}

/**
 * O que há de errado com `what` ("o preço"): `ask` se falta; que passa do limite; ou que não
 * deu para entender. "Informe o preço", com o preço escrito, não ajudava.
 */
export function moneyProblem(
  what: string,
  text: string,
  ask: string,
  limitCents: number,
): string | null {
  const typed = text.trim();
  if (typed === '') return ask;
  const cents = parseBRL(typed);
  if (cents === null ? isTooMuchMoney(typed) : cents > limitCents) {
    return `Confira ${what}: "${typed}" passa de ${formatBRL(limitCents)}.`;
  }
  if (cents === null) return `Não entendi ${what} "${typed}". Ex.: 12,50.`;
  return cents === 0 ? ask : null;
}

/** Unidades inteiras digitadas → milésimos; `null` se não for um número inteiro. */
export function typedUnits(text: string): number | null {
  const units = typedWhole(text);
  return units === null ? null : units * MILLI_PER_UNIT;
}
