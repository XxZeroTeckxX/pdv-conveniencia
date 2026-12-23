// Estoque: lotes, FEFO, custo
// proporcional sem centavo perdido e validade. Tudo em inteiros: custo do lote em centavos,
// quantidade em milésimos, custo de referência em centésimos de centavo.
import { assertSafeInteger, divideRoundHalfUp, multiplySafe } from './integers.ts';
import type { Cents } from './money.ts';
import { UNIT_COST_PER_REAL, type UnitCost } from './products.ts';
import { MILLI_PER_UNIT, type QtyMilli } from './quantity.ts';
import { localParts } from './schedule.ts';
import { STORE_TIME_ZONE } from './dates.ts';

/**
 * Limites de uma linha de entrada e de um ajuste: até 10 mil unidades e R$ 1 milhão. Bem
 * acima do que a loja usa, e longe do limite das contas em inteiros.
 */
export const MAX_STOCK_QTY_MILLI = 10_000 * MILLI_PER_UNIT;
export const MAX_ENTRY_LINE_COST_CENTS = 100_000_000;
export const STOCK_NOTE_MAX_LENGTH = 200;
/** Linhas numa entrada de mercadoria. */
export const MAX_ENTRY_LINES = 200;

/** Motivos de ajuste de estoque. O motivo é obrigatório. */
export const ADJUSTMENT_REASONS = ['loss', 'breakage', 'expiry', 'inventory'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export const ADJUSTMENT_REASON_LABELS: Readonly<Record<AdjustmentReason, string>> = {
  loss: 'Perda',
  breakage: 'Quebra',
  expiry: 'Vencido',
  inventory: 'Quantidade corrigida',
};

/** Tipos de movimentação. Venda e devolução chegam nas fases 7 e 8. */
export const MOVEMENT_TYPES = [
  'entry',
  'entry_reversal',
  'adjustment',
  'settlement',
  'sale',
  'sale_reversal',
  'return',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const MOVEMENT_TYPE_LABELS: Readonly<Record<MovementType, string>> = {
  entry: 'Mercadoria recebida',
  entry_reversal: 'Entrada desfeita',
  adjustment: 'Baixa',
  settlement: 'Acerto de venda sem estoque',
  sale: 'Venda',
  sale_reversal: 'Venda cancelada',
  return: 'Devolução',
};

// ---------------------------------------------------------------------------------------
// Datas da loja

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Data de hoje na loja ("AAAA-MM-DD"), no fuso dela, não em UTC. */
export function storeDate(now: Date, timeZone: string = STORE_TIME_ZONE): string {
  const parts = localParts(now, timeZone);
  return `${String(parts.year)}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/** "2026-12-30" + 3 → "2027-01-02". */
export function addDays(isoDate: string, days: number): string {
  const match = ISO_DATE.exec(isoDate);
  if (!match) throw new RangeError(`Data inválida: ${isoDate}`);
  assertSafeInteger(days, 'Dias');
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

export type ExpiryStatus = 'expired' | 'expiring' | 'ok';

/**
 * Situação de uma validade: vencido se a data já passou (o que vence hoje ainda
 * vale hoje); vencendo se faltam `alertDays` dias ou menos; senão, ok.
 */
export function expiryStatus(expiryDate: string, today: string, alertDays: number): ExpiryStatus {
  if (expiryDate < today) return 'expired';
  if (expiryDate <= addDays(today, alertDays)) return 'expiring';
  return 'ok';
}

// ---------------------------------------------------------------------------------------
// Custo

/**
 * Custo que sai de um lote: a parte proporcional do custo que resta,
 * `arredonda(custo_restante × qtd_saída ÷ qtd_restante)`. Quando sai tudo o que resta, leva
 * o resto exato: a soma das saídas é sempre o custo total do lote.
 */
export function proportionalCost(
  remainingCost: Cents,
  remainingQty: QtyMilli,
  qtyOut: QtyMilli,
): Cents {
  assertSafeInteger(remainingCost, 'Custo restante');
  assertSafeInteger(remainingQty, 'Quantidade restante');
  assertSafeInteger(qtyOut, 'Quantidade');
  if (qtyOut <= 0 || qtyOut > remainingQty) {
    throw new RangeError(
      `Saída de ${String(qtyOut)} de um lote com ${String(remainingQty)} (milésimos)`,
    );
  }
  if (qtyOut === remainingQty) return remainingCost;
  return divideRoundHalfUp(multiplySafe(remainingCost, qtyOut), remainingQty);
}

/** Custo em centavos de uma quantidade pelo custo de referência (estoque negativo). */
export function costAtReference(refCost: UnitCost, qtyMilli: QtyMilli): Cents {
  return divideRoundHalfUp(
    multiplySafe(refCost, qtyMilli),
    (UNIT_COST_PER_REAL / 100) * MILLI_PER_UNIT,
  );
}

/** Custo por unidade (centésimos de centavo) de um lote: R$ 25,00 por 12 un → 20833. */
export function unitCostOf(totalCents: Cents, qtyMilli: QtyMilli): UnitCost {
  if (qtyMilli <= 0) throw new RangeError('Quantidade do lote precisa ser maior que zero');
  return divideRoundHalfUp(
    multiplySafe(totalCents, (UNIT_COST_PER_REAL / 100) * MILLI_PER_UNIT),
    qtyMilli,
  );
}

// ---------------------------------------------------------------------------------------
// FEFO

/** O que resta de um lote. `lotId` também dá a ordem de entrada (o mais antigo é o menor). */
export interface LotBalance {
  lotId: number;
  expiryDate: string | null;
  qtyMilli: QtyMilli;
  costCents: Cents;
}

export interface Allocation {
  lotId: number;
  qtyMilli: QtyMilli;
  costCents: Cents;
}

export interface FefoResult {
  allocations: Allocation[];
  /** O que faltou: vira saldo negativo ou recusa, conforme a política. */
  shortfallMilli: QtyMilli;
}

/**
 * - `sale`: venda. Lote vencido nunca sai.
 * - `removal`: ajuste para menos no automático. Os vencidos saem primeiro, porque são os que
 *   já deviam ter saído; depois, a ordem FEFO.
 */
export type FefoMode = 'sale' | 'removal';

function fefoOrder(a: LotBalance, b: LotBalance): number {
  if (a.expiryDate !== b.expiryDate) {
    if (a.expiryDate === null) return 1;
    if (b.expiryDate === null) return -1;
    return a.expiryDate < b.expiryDate ? -1 : 1;
  }
  return a.lotId - b.lotId;
}

/**
 * Escolhe de quais lotes sai `qtyMilli` (FEFO: vence primeiro, sai primeiro; sem validade
 * por último; empate pela ordem de entrada) e quanto custa cada parte.
 */
export function allocateFefo(
  lots: readonly LotBalance[],
  qtyMilli: QtyMilli,
  today: string,
  mode: FefoMode = 'sale',
): FefoResult {
  assertSafeInteger(qtyMilli, 'Quantidade');
  if (qtyMilli <= 0) throw new RangeError('Quantidade precisa ser maior que zero');
  const available = lots.filter((lot) => lot.qtyMilli > 0);
  const isExpired = (lot: LotBalance): boolean => lot.expiryDate !== null && lot.expiryDate < today;
  const ordered =
    mode === 'sale'
      ? available.filter((lot) => !isExpired(lot)).sort(fefoOrder)
      : [
          ...available.filter(isExpired).sort(fefoOrder),
          ...available.filter((lot) => !isExpired(lot)).sort(fefoOrder),
        ];

  const allocations: Allocation[] = [];
  let missing = qtyMilli;
  for (const lot of ordered) {
    if (missing === 0) break;
    const take = Math.min(missing, lot.qtyMilli);
    allocations.push({
      lotId: lot.lotId,
      qtyMilli: take,
      costCents: proportionalCost(lot.costCents, lot.qtyMilli, take),
    });
    missing -= take;
  }
  return { allocations, shortfallMilli: missing };
}

/**
 * Contagem: quantas unidades sobram em relação aos lotes, e pedem validade. O vendido sem
 * estoque (`pendingMilli`, zero ou negativo) sai antes dos lotes: as vendidas saíram deles
 *. Negativo: faltam. A tela e o servidor fazem a mesma conta.
 */
export function countSurplus(
  countedMilli: QtyMilli,
  lotsMilli: QtyMilli,
  pendingMilli: QtyMilli,
): QtyMilli {
  return countedMilli - Math.max(0, lotsMilli + Math.min(0, pendingMilli));
}

// ---------------------------------------------------------------------------------------
// Linha de entrada de mercadoria

/** 3 fardos de 12 → 36 un (em milésimos). */
export function entryQuantity(packs: number, factorMilli: QtyMilli): QtyMilli {
  assertSafeInteger(packs, 'Embalagens');
  return multiplySafe(packs, factorMilli);
}
