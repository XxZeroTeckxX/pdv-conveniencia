// Quantidade é sempre um inteiro em milésimos da unidade (3 un → 3000; 0,350 kg → 350).
// Hoje tudo é vendido por unidade inteira; o formato já aceita fração.
import { assertSafeInteger, multiplySafe } from './integers.ts';

export type QtyMilli = number;

export const MILLI_PER_UNIT = 1000;

export interface QuantityOptions {
  /** `true` só para unidades fracionáveis (kg, litro). Padrão: unidades inteiras. */
  fractional?: boolean;
}

export function unitsToMilli(units: number): QtyMilli {
  return multiplySafe(units, MILLI_PER_UNIT);
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** 3000 → "3"; com fração: 350 → "0,350". */
export function formatQuantity(qtyMilli: QtyMilli, options: QuantityOptions = {}): string {
  assertSafeInteger(qtyMilli, 'Quantidade');
  const negative = qtyMilli < 0;
  const absolute = Math.abs(qtyMilli);
  const remainder = absolute % MILLI_PER_UNIT;
  const whole = groupThousands(String((absolute - remainder) / MILLI_PER_UNIT));
  const sign = negative ? '-' : '';
  if (options.fractional === true) {
    return `${sign}${whole},${String(remainder).padStart(3, '0')}`;
  }
  if (remainder !== 0) {
    throw new RangeError(`Quantidade fracionada em unidade inteira: ${String(qtyMilli)}`);
  }
  return `${sign}${whole}`;
}

const INTEGER = /^\d+$/;
const DECIMAL = /^(\d+)(?:[,.](\d{1,3}))?$/;

/**
 * Lê uma quantidade digitada (maior que zero) e devolve milésimos, ou `null` se inválida.
 * Unidades inteiras só aceitam números inteiros; fracionáveis aceitam até 3 casas.
 */
export function parseQuantity(text: string, options: QuantityOptions = {}): QtyMilli | null {
  const cleaned = text.trim();
  let qtyMilli: number;
  if (options.fractional === true) {
    const match = DECIMAL.exec(cleaned);
    if (!match) return null;
    qtyMilli = Number(match[1] ?? '0') * MILLI_PER_UNIT + Number((match[2] ?? '').padEnd(3, '0'));
  } else {
    if (!INTEGER.test(cleaned)) return null;
    qtyMilli = Number(cleaned) * MILLI_PER_UNIT;
  }
  return Number.isSafeInteger(qtyMilli) && qtyMilli > 0 ? qtyMilli : null;
}
