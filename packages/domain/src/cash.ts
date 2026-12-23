// Caixa: valor esperado na gaveta, contagem por cédula, data
// do caixa, fechamento previsto e aviso de caixa aberto. Dinheiro sempre em centavos.
import { formatDate, formatDateTime, STORE_TIME_ZONE } from './dates.ts';
import { assertSafeInteger } from './integers.ts';
import { sumCents, type Cents } from './money.ts';
import { parseWallTime, zonedInstant } from './schedule.ts';
import { WEEKDAY_LABELS, type StoreDay } from './settings.ts';
import { addDays, storeDate } from './stock.ts';

/** Limite de um valor do caixa (fundo, sangria, suprimento, moedas): R$ 100.000,00. */
export const MAX_CASH_AMOUNT_CENTS = 10_000_000;
/** Motivo da sangria ou do suprimento. */
export const CASH_REASON_MAX_LENGTH = 200;
/** Motivo da sangria que a reabertura grava: o que foi tirado no fechamento desfeito. */
export const CASH_REOPEN_REASON = 'Retirado no fechamento (caixa reaberto)';
/** Observação do fechamento. */
export const CASH_NOTE_MAX_LENGTH = 400;
/** Notas de um mesmo valor numa contagem. */
export const MAX_NOTE_COUNT = 10_000;

/** Movimentos da gaveta lançados à mão. O reembolso fica na devolução. */
export const CASH_MOVEMENT_TYPES = ['withdrawal', 'supply'] as const;
export type CashMovementType = (typeof CASH_MOVEMENT_TYPES)[number];

export const CASH_MOVEMENT_TYPE_LABELS: Readonly<Record<CashMovementType, string>> = {
  withdrawal: 'Retirado',
  supply: 'Colocado',
};

// ---------------------------------------------------------------------------------------
// Contagem do dinheiro (somador de cédulas)

/** Cédulas do real, em centavos, da maior para a menor. As moedas entram pelo total. */
export const CASH_NOTE_VALUES = [20000, 10000, 5000, 2000, 1000, 500, 200] as const;
export type CashNoteValue = (typeof CASH_NOTE_VALUES)[number];

export interface CashCount {
  /** Quantas notas de cada valor, pela chave em centavos: { "5000": 3 } = 3 notas de R$ 50. */
  notes: Readonly<Record<string, number>>;
  /** Total das moedas, em centavos. */
  coinsCents: Cents;
}

/**
 * Total da contagem. Recusa cédula que não existe, quantidade negativa ou fracionada e
 * valores acima dos limites.
 */
export function cashCountTotal(count: CashCount): Cents {
  const allowed = new Set<string>(CASH_NOTE_VALUES.map(String));
  const parts: Cents[] = [];
  for (const [key, quantity] of Object.entries(count.notes)) {
    if (!allowed.has(key)) throw new RangeError(`Cédula inexistente: ${key} centavos`);
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > MAX_NOTE_COUNT) {
      throw new RangeError(`Quantidade de notas inválida (0 a ${String(MAX_NOTE_COUNT)})`);
    }
    parts.push(Number(key) * quantity);
  }
  const coins = count.coinsCents;
  if (!Number.isSafeInteger(coins) || coins < 0 || coins > MAX_CASH_AMOUNT_CENTS) {
    throw new RangeError('Total das moedas inválido');
  }
  parts.push(coins);
  return sumCents(parts);
}

// ---------------------------------------------------------------------------------------
// Valor esperado na gaveta

export interface CashFlow {
  /** Fundo de troco informado na abertura. */
  openingFloatCents: Cents;
  /** Dinheiro recebido nas vendas. */
  cashReceivedCents: Cents;
  /** Troco dado nas vendas. */
  changeCents: Cents;
  /** Reembolsos em dinheiro. */
  cashRefundsCents: Cents;
  withdrawalsCents: Cents;
  suppliesCents: Cents;
}

/** Fundo + dinheiro recebido − troco − reembolsos em dinheiro − sangrias + suprimentos. */
export function expectedCashCents(flow: CashFlow): Cents {
  return sumCents([
    flow.openingFloatCents,
    flow.cashReceivedCents,
    -flow.changeCents,
    -flow.cashRefundsCents,
    -flow.withdrawalsCents,
    flow.suppliesCents,
  ]);
}

export type CashDifferenceKind = 'match' | 'over' | 'short';

/** Contado − esperado: positivo é sobra; negativo, falta. */
export function cashDifference(
  countedCents: Cents,
  expectedCents: Cents,
): { cents: Cents; kind: CashDifferenceKind } {
  const cents = sumCents([countedCents, -expectedCents]);
  return { cents, kind: cents === 0 ? 'match' : cents > 0 ? 'over' : 'short' };
}

// ---------------------------------------------------------------------------------------
// Data do caixa, fechamento previsto e aviso

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function dateParts(isoDate: string): { year: number; month: number; day: number } {
  const match = ISO_DATE.exec(isoDate);
  if (!match) throw new RangeError(`Data inválida: ${isoDate}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/** Dia da semana de uma data "AAAA-MM-DD" (0 = domingo), sem depender de fuso. */
export function weekdayOf(isoDate: string): number {
  const { year, month, day } = dateParts(isoDate);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** "2026-12-18" → "sexta, 18/12/2026". */
export function formatBusinessDate(isoDate: string): string {
  const weekday = WEEKDAY_LABELS[weekdayOf(isoDate)] ?? '';
  return `${weekday.toLowerCase()}, ${formatDate(isoDate)}`;
}

/** Meia-noite do fim da data (o começo do dia seguinte), no fuso da loja. */
function endOfDate(isoDate: string, timeZone: string): Date {
  const next = dateParts(addDays(isoDate, 1));
  return zonedInstant(next.year, next.month, next.day, { hour: 0, minute: 0 }, timeZone);
}

/**
 * Fechamento previsto do caixa da data: o horário de fechamento daquele dia da semana.
 * Fechar "antes" de abrir (18:00 às 02:00, ou às 00:00) é no dia seguinte. Dia marcado como
 * fechado nas configurações: meia-noite do fim da data.
 */
export function scheduledClosing(
  businessDate: string,
  storeHours: readonly StoreDay[],
  timeZone: string = STORE_TIME_ZONE,
): Date {
  const day = storeHours[weekdayOf(businessDate)];
  if (day?.open !== true) return endOfDate(businessDate, timeZone);
  const closesNextDay = day.closesAt <= day.opensAt;
  const date = dateParts(closesNextDay ? addDays(businessDate, 1) : businessDate);
  return zonedInstant(date.year, date.month, date.day, parseWallTime(day.closesAt), timeZone);
}

/**
 * Até quando o caixa da data pode ficar aberto sem aviso: o fechamento previsto mais a
 * margem.
 */
export function cashDeadline(
  businessDate: string,
  storeHours: readonly StoreDay[],
  warningMinutes: number,
  timeZone: string = STORE_TIME_ZONE,
): Date {
  assertSafeInteger(warningMinutes, 'Margem do aviso');
  const closing = scheduledClosing(businessDate, storeHours, timeZone);
  return new Date(closing.getTime() + warningMinutes * 60_000);
}

/**
 * Até quando dá para reabrir o caixa fechado: a hora do aviso ou, na loja que fecha
 * cedo, a virada do dia, enquanto a data do caixa ainda é a dele.
 */
export function cashReopenLimit(
  businessDate: string,
  storeHours: readonly StoreDay[],
  warningMinutes: number,
  timeZone: string = STORE_TIME_ZONE,
): Date {
  const deadline = cashDeadline(businessDate, storeHours, warningMinutes, timeZone);
  const midnight = endOfDate(businessDate, timeZone);
  return deadline.getTime() > midnight.getTime() ? deadline : midnight;
}

/**
 * Data do caixa aberto agora: a de hoje, ou a de ontem se ainda não passou o
 * fechamento previsto de ontem (aberto no sábado à 01:00, com a sexta indo até as 02:00,
 * conta como sexta).
 */
export function businessDateFor(
  now: Date,
  storeHours: readonly StoreDay[],
  timeZone: string = STORE_TIME_ZONE,
): string {
  const today = storeDate(now, timeZone);
  const yesterday = addDays(today, -1);
  const yesterdayClosing = scheduledClosing(yesterday, storeHours, timeZone);
  return now.getTime() < yesterdayClosing.getTime() ? yesterday : today;
}

/**
 * O instante em que a data do caixa deixa de ser esta e passa a ser a seguinte, a mesma conta de
 * `businessDateFor`: o fechamento previsto ou, na loja que fecha antes, a meia-noite.
 */
export function businessDateEnd(
  businessDate: string,
  storeHours: readonly StoreDay[],
  timeZone: string = STORE_TIME_ZONE,
): Date {
  const closing = scheduledClosing(businessDate, storeHours, timeZone);
  const midnight = endOfDate(businessDate, timeZone);
  return closing.getTime() > midnight.getTime() ? closing : midnight;
}

/** Até as 5 da manhã, ainda é a noite da véspera. */
export const NIGHT_END_HOUR = 5;

/**
 * O "hoje" das telas e dos relatórios: a data do caixa de agora ou, de madrugada, ainda a da
 * véspera, se foi dela o último caixa. Com a loja fechando à meia-noite, à 00:06 "Hoje" vinha
 * zerado com o caixa do dia aberto, ou recém-fechado. Caixa esquecido aberto não vira
 * "hoje": de manhã, o dia já é outro.
 */
export function shownToday(
  now: Date,
  storeHours: readonly StoreDay[],
  lastCashDate: string | null,
  timeZone: string = STORE_TIME_ZONE,
): string {
  const date = storeDate(now, timeZone);
  const today = businessDateFor(now, storeHours, timeZone);
  const hour = Number(formatDateTime(now.toISOString(), timeZone).slice(11, 13));
  if (today !== date || hour >= NIGHT_END_HOUR) return today;
  const eve = addDays(date, -1);
  return lastCashDate === eve ? eve : today;
}
