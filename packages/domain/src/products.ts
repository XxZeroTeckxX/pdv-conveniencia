// Produtos: nomes, limites, custo de referência com 4
// casas, preço do fardo e margem. Tudo em inteiros.
import { assertSafeInteger, divideRoundHalfUp, multiplySafe } from './integers.ts';
import { multiplyByQuantity, type Cents } from './money.ts';
import { formatQuantity, MILLI_PER_UNIT, type QtyMilli } from './quantity.ts';

export const PRODUCT_NAME_MAX_LENGTH = 80;
export const CATEGORY_NAME_MAX_LENGTH = 40;
export const PACK_LABEL_MAX_LENGTH = 30;
/** Maior preço aceito: R$ 100.000,00. Protege contra um código lido no campo de preço. */
export const MAX_PRICE_CENTS = 10_000_000;
/** Maior embalagem: 1.000 unidades. */
export const MAX_PACK_FACTOR_MILLI = 1000 * MILLI_PER_UNIT;
/** Maior "avisar quando restar menos de": 1 milhão de unidades. */
export const MAX_MIN_STOCK_MILLI = 1_000_000 * MILLI_PER_UNIT;
/** Dias de alerta de validade próprios do produto: de 1 a 365. */
export const MAX_EXPIRY_ALERT_DAYS = 365;

/** O nome da embalagem; sem nome cadastrado, "Fardo com 12". */
export function packName(label: string | null, factorMilli: QtyMilli): string {
  return label ?? `Fardo com ${formatQuantity(factorMilli)}`;
}

/**
 * Como a venda chama o produto: "Coca-Cola Lata"; pelo fardo, "Coca-Cola Lata (Fardo 12)". Um
 * fardo sem nome aparecia igual à unidade, só com o preço diferente.
 */
export function saleDescription(name: string, label: string | null, factorMilli: QtyMilli): string {
  return factorMilli === MILLI_PER_UNIT ? name : `${name} (${packName(label, factorMilli)})`;
}

/** Nome sem espaços nas pontas e sem espaços repetidos; `null` se vazio ou longo demais. */
export function normalizeName(name: string, maxLength: number): string | null {
  const normalized = name.trim().replace(/\s+/g, ' ');
  if (normalized.length === 0 || normalized.length > maxLength) return null;
  return normalized;
}

/**
 * Custo de referência unitário em centésimos de centavo (1/10000 de real):
 * R$ 2,0833 → 20833. Assim o custo de um fardo dividido por unidade não perde centavos.
 */
export type UnitCost = number;

export const UNIT_COST_PER_REAL = 10_000;
/** Maior custo unitário aceito: o mesmo teto do preço. */
export const MAX_UNIT_COST = MAX_PRICE_CENTS * 100;
/** Inteiro com ou sem ponto de milhar, e até 4 casas depois da vírgula. */
const COST_WITH_COMMA = /^([1-9]\d{0,2}(?:\.\d{3})+|\d{0,7})(?:,(\d{1,4}))?$/;
/** Ponto no lugar da vírgula; com 3 dígitos depois dele é milhar, como no preço. */
const COST_WITH_DOT = /^(\d{0,7})\.(\d{1,2}|\d{4})$/;
/** Milhar não começa por zero: "0.583", da calculadora, são 58 centavos. */
const COST_BELOW_ONE = /^(0?)\.(\d{3})$/;

/**
 * "2,0833", "R$ 2,08", "2.5", ",50", "2" → centésimos de centavo; `null` se inválido. Lê tudo o
 * que `formatUnitCostNumber` escreve: "2.100,00" era recusado pela própria tela.
 */
export function parseUnitCost(text: string): UnitCost | null {
  const cleaned = text.trim().replace(/^R\$\s*/i, '');
  const match =
    COST_WITH_COMMA.exec(cleaned) ?? COST_WITH_DOT.exec(cleaned) ?? COST_BELOW_ONE.exec(cleaned);
  const reais = (match?.[1] ?? '').replaceAll('.', '');
  const decimals = match?.[2] ?? '';
  if (reais === '' && decimals === '') return null;
  const cost = Number(reais) * UNIT_COST_PER_REAL + Number(decimals.padEnd(4, '0'));
  return cost <= MAX_UNIT_COST ? cost : null;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** 20833 → "2,0833"; 20000 → "2,00"; 20830 → "2,083"; 12345678 → "1.234,5678". */
export function formatUnitCostNumber(cost: UnitCost): string {
  assertSafeInteger(cost, 'Custo');
  if (cost < 0) throw new RangeError('Custo negativo');
  const reais = (cost - (cost % UNIT_COST_PER_REAL)) / UNIT_COST_PER_REAL;
  let fraction = String(cost % UNIT_COST_PER_REAL).padStart(4, '0');
  while (fraction.length > 2 && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  return `${groupThousands(String(reais))},${fraction}`;
}

/** 20833 → "R$ 2,0833". */
export function formatUnitCost(cost: UnitCost): string {
  return `R$\u00a0${formatUnitCostNumber(cost)}`;
}

/**
 * Preço de uma embalagem: o preço próprio dela, se houver; senão, fator × preço da
 * unidade. O fator vem em milésimos (fardo de 12 = 12000).
 */
export function packPriceCents(
  unitPriceCents: Cents,
  factorMilli: QtyMilli,
  ownPriceCents: Cents | null,
): Cents {
  return ownPriceCents ?? multiplyByQuantity(unitPriceCents, factorMilli);
}

/** Margem sobre o preço, em pontos-base (25,5% = 2550); `null` sem preço. */
export function marginBps(priceCents: Cents, cost: UnitCost): number | null {
  assertSafeInteger(priceCents, 'Preço');
  if (priceCents <= 0) return null;
  const priceInCostUnits = multiplySafe(priceCents, UNIT_COST_PER_REAL / 100);
  return divideRoundHalfUp(multiplySafe(priceInCostUnits - cost, 10_000), priceInCostUnits);
}
