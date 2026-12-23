// Dinheiro é sempre um inteiro em centavos. Nada aqui usa ponto flutuante: a conversão
// de texto para centavos e de centavos para texto é feita com dígitos e inteiros.
import { assertSafeInteger, divideRoundHalfUp, multiplySafe } from './integers.ts';
import { MILLI_PER_UNIT, type QtyMilli } from './quantity.ts';

/** Valor em centavos (R$ 12,90 → 1290). */
export type Cents = number;

/**
 * Maior valor aceito num campo digitado: R$ 1 milhão. Acima disso é um código de barras lido
 * no campo errado, que estourava as contas da tela.
 */
export const MAX_TYPED_CENTS: Cents = 100_000_000;

export function assertCents(value: number, name = 'Valor'): void {
  assertSafeInteger(value, name);
}

/** Soma valores em centavos, falhando se algum não for inteiro ou se estourar o limite. */
export function sumCents(values: readonly Cents[]): Cents {
  let total = 0;
  for (const value of values) {
    assertCents(value);
    total += value;
    assertSafeInteger(total, 'Total');
  }
  return total;
}

/** Preço unitário × quantidade (em milésimos), com arredondamento comercial no centavo. */
export function multiplyByQuantity(unitPriceCents: Cents, qtyMilli: QtyMilli): Cents {
  return divideRoundHalfUp(multiplySafe(unitPriceCents, qtyMilli), MILLI_PER_UNIT);
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** 123456 → "1.234,56" (sem o símbolo da moeda). */
export function formatCentsNumber(cents: Cents): string {
  assertCents(cents);
  const negative = cents < 0;
  const absolute = Math.abs(cents);
  const reais = (absolute - (absolute % 100)) / 100;
  const centavos = String(absolute % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${groupThousands(String(reais))},${centavos}`;
}

/**
 * 123456 → "R$ 1.234,56"; −1290 → "−R$ 12,90". O espaço não quebra a linha: o "R$" ficava no
 * fim de uma e o valor na outra.
 */
export function formatBRL(cents: Cents): string {
  const text = `R$\u00a0${formatCentsNumber(Math.abs(cents))}`;
  return cents < 0 ? `−${text}` : text;
}

/** Milhar não começa por zero: "0.500" virava R$ 500,00. */
const WITH_COMMA = /^([1-9]\d{0,2}(?:\.\d{3})+|\d+)?(?:,(\d{1,2}))?$/;
const DOT_AS_DECIMAL = /^(\d*)\.(\d{1,2})$/;

/**
 * Lê um valor digitado em reais e devolve centavos, ou `null` se não for um valor válido.
 * Aceita "12", "12,9", "12,90", ",90", "1.234,56", "R$ 12,90" e, para quem digita no teclado
 * numérico, "12.90" e ".90" (ponto seguido de 1 ou 2 dígitos no fim é vírgula decimal).
 * "1.234" é mil duzentos e trinta e quatro reais. Valores negativos e os que passam de
 * `MAX_TYPED_CENTS` são recusados.
 */
export function parseBRL(text: string): Cents | null {
  const cleaned = text.trim().replace(/^R\$\s*/i, '');
  if (cleaned === '') return null;

  let reaisDigits: string;
  let centavosDigits: string;
  const dotDecimal = DOT_AS_DECIMAL.exec(cleaned);
  if (dotDecimal) {
    reaisDigits = dotDecimal[1] ?? '0';
    centavosDigits = dotDecimal[2] ?? '';
  } else {
    const match = WITH_COMMA.exec(cleaned);
    if (!match || (match[1] === undefined && match[2] === undefined)) return null;
    reaisDigits = (match[1] ?? '0').replaceAll('.', '');
    centavosDigits = match[2] ?? '';
  }

  const reais = Number(reaisDigits);
  const centavos = Number(centavosDigits.padEnd(2, '0'));
  const cents = reais * 100 + centavos;
  return cents <= MAX_TYPED_CENTS ? cents : null;
}
