// Relatórios: o período pela data do caixa, as contas do lucro e a
// planilha CSV. O relatório lê só o que ficou congelado na venda (preço, custo, taxa e
// desconto). Devolução e cancelamento contam no dia em que foram feitos, e a taxa da
// maquininha fica mesmo com o estorno.
import { weekdayOf } from './cash.ts';
import { formatDate } from './dates.ts';
import { divideRoundHalfUp, multiplySafe } from './integers.ts';
import type { Cents } from './money.ts';
import type { PaymentMethod } from './payments.ts';
import { apportion } from './promotions.ts';
import { MILLI_PER_UNIT, type QtyMilli } from './quantity.ts';
import { addDays } from './stock.ts';

// ---------------------------------------------------------------------------------------
// Período

export const REPORT_PRESETS = [
  'today',
  'yesterday',
  'week',
  'month',
  'last-month',
  'year',
] as const;
export type ReportPreset = (typeof REPORT_PRESETS)[number];

export const REPORT_PRESET_LABELS: Readonly<Record<ReportPreset, string>> = {
  today: 'Hoje',
  yesterday: 'Ontem',
  week: 'Esta semana',
  month: 'Este mês',
  'last-month': 'Mês passado',
  year: 'Este ano',
};

/** De e até, pela data do caixa (`AAAA-MM-DD`), as duas incluídas. */
export interface ReportPeriod {
  from: string;
  to: string;
}

/** Período mais longo aceito: 5 anos. */
export const MAX_REPORT_DAYS = 1827;
/** Até quantos dias o relatório de vendas agrupa por dia; acima, por mês. */
export const MAX_DAILY_REPORT_DAYS = 62;

/** Período pronto a partir da data do caixa de hoje. A semana vai de segunda a domingo. */
export function presetPeriod(preset: ReportPreset, today: string): ReportPeriod {
  const month = today.slice(0, 7);
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const yesterday = addDays(today, -1);
      return { from: yesterday, to: yesterday };
    }
    case 'week':
      return { from: addDays(today, -((weekdayOf(today) + 6) % 7)), to: today };
    case 'month':
      return { from: `${month}-01`, to: today };
    case 'last-month': {
      const lastDay = addDays(`${month}-01`, -1);
      return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay };
    }
    case 'year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
  }
}

function isRealIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    formatDate(value);
    return true;
  } catch {
    return false;
  }
}

/** Dias do período, contando as duas pontas. */
export function periodDays(period: ReportPeriod): number {
  const start = Date.parse(`${period.from}T00:00:00Z`);
  const end = Date.parse(`${period.to}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000) + 1;
}

/** Confere o período e devolve o problema, ou `null`. */
export function periodProblem(period: ReportPeriod): string | null {
  if (!isRealIsoDate(period.from) || !isRealIsoDate(period.to)) {
    return 'Informe as datas do período (dd/mm/aaaa).';
  }
  if (period.from > period.to) return 'A data inicial passa da final.';
  if (periodDays(period) > MAX_REPORT_DAYS) return 'O período passa de 5 anos.';
  return null;
}

export type ReportGrouping = 'day' | 'month';

/** Por dia até 62 dias; por mês acima disso. */
export function groupingFor(period: ReportPeriod): ReportGrouping {
  return periodDays(period) <= MAX_DAILY_REPORT_DAYS ? 'day' : 'month';
}

// ---------------------------------------------------------------------------------------
// Lucro

/** O que o servidor soma no período (todos os valores em centavos). */
export interface ProfitInput {
  /** Vendas do período pelo preço cheio. */
  grossCents: Cents;
  /** Desconto dos combos dessas vendas. */
  discountCents: Cents;
  /** Valor devolvido nas devoluções e cancelamentos feitos no período. */
  refundsCents: Cents;
  /** Custo congelado nos itens das vendas do período. */
  salesCostCents: Cents;
  /** Custo das unidades devolvidas no período (as que voltaram e as que não voltaram). */
  returnedCostCents: Cents;
  /** Custo das unidades devolvidas que não voltaram ao estoque (viram perda). */
  returnLossCents: Cents;
  /** Taxas congeladas nos pagamentos das vendas do período. */
  feesCents: Cents;
  /** Perdas de estoque: perda, quebra, vencimento e falta na contagem (custo). */
  adjustmentLossCents: Cents;
  /** Sobras na contagem (custo do lote criado). */
  gainsCents: Cents;
  /**
   * Diferença de custo das vendas sem estoque, acertada na entrada (custo de referência −
   * custo do lote): negativa quando o produto custou mais do que se supôs na venda.
   */
  settlementCents: Cents;
  /** Vendas feitas, sem as canceladas no mesmo dia. */
  salesCount: number;
  /** Valor das vendas canceladas no mesmo dia: fora da média. */
  cancelledCents: Cents;
}

export interface ProfitTotals extends ProfitInput {
  /** Vendas líquidas (preço cheio − combos). */
  salesCents: Cents;
  /** Receita: vendas líquidas − devoluções. */
  revenueCents: Cents;
  /** Custo das mercadorias: custo das vendas − custo devolvido. */
  costCents: Cents;
  grossProfitCents: Cents;
  /** Margem do lucro bruto sobre a receita, em pontos-base; `null` sem receita. */
  grossMarginBps: number | null;
  profitAfterFeesCents: Cents;
  /** Todas as perdas: ajustes e devoluções que não voltaram. */
  lossesCents: Cents;
  /** Lucro depois das taxas − perdas + sobras + diferença de custo. */
  resultCents: Cents;
  /** Quanto cada venda deu, em média; `null` sem venda. */
  averageTicketCents: Cents | null;
}

/** Margem sobre a receita em pontos-base (25,5% = 2550); `null` sem receita. */
export function marginOf(profitCents: Cents, revenueCents: Cents): number | null {
  if (revenueCents <= 0) return null;
  return Math.round((profitCents * 10_000) / revenueCents);
}

/**
 * Percentual inteiro de `part` em `whole`, para as telas; `null` sem o que dividir. Arredonda uma
 * vez só: passando antes pelos pontos-base, 37,497% virava 37,50% e depois 38%.
 */
export function wholePercent(part: number, whole: number): number | null {
  return whole <= 0 ? null : divideRoundHalfUp(multiplySafe(part, 100), whole);
}

/** Vendas líquidas ÷ número de vendas, sem as canceladas no mesmo dia. */
export function averageTicket(
  salesCents: Cents,
  cancelledCents: Cents,
  salesCount: number,
): Cents | null {
  return salesCount === 0 ? null : Math.round((salesCents - cancelledCents) / salesCount);
}

export function profitTotals(input: ProfitInput): ProfitTotals {
  const salesCents = input.grossCents - input.discountCents;
  const revenueCents = salesCents - input.refundsCents;
  const costCents = input.salesCostCents - input.returnedCostCents;
  const grossProfitCents = revenueCents - costCents;
  const profitAfterFeesCents = grossProfitCents - input.feesCents;
  const lossesCents = input.adjustmentLossCents + input.returnLossCents;
  return {
    ...input,
    salesCents,
    revenueCents,
    costCents,
    grossProfitCents,
    grossMarginBps: marginOf(grossProfitCents, revenueCents),
    profitAfterFeesCents,
    lossesCents,
    resultCents: profitAfterFeesCents - lossesCents + input.gainsCents + input.settlementCents,
    averageTicketCents: averageTicket(salesCents, input.cancelledCents, input.salesCount),
  };
}

/** Precisão da proporção de cada forma (milionésimos): exata na soma e segura até R$ 10 mi. */
const SPLIT_SCALE = 1_000_000;

/**
 * Divide um custo entre as formas de pagamento pelo peso de cada uma (maior resto: a soma
 * fecha no centavo). Venda com pagamento misto: o custo vai para cada forma na proporção
 * do que ela pagou. Os pesos podem ter casas decimais (vêm da soma das vendas).
 */
export function splitByMethod(
  totalCents: Cents,
  weights: Readonly<Partial<Record<PaymentMethod, number>>>,
  methods: readonly PaymentMethod[],
): Record<PaymentMethod, Cents> {
  const raw = methods.map((method) => Math.max(0, weights[method] ?? 0));
  const sum = raw.reduce((acc, weight) => acc + weight, 0);
  const shares = apportion(
    totalCents,
    raw.map((weight) => (sum > 0 ? Math.round((weight / sum) * SPLIT_SCALE) : 0)),
  );
  const result = { cash: 0, pix: 0, debit: 0, credit: 0 };
  methods.forEach((method, index) => {
    result[method] = shares[index] ?? 0;
  });
  return result;
}

// ---------------------------------------------------------------------------------------
// Planilha CSV (abre no Excel em português: separador `;`, vírgula decimal, BOM do UTF-8)

/** Número já formatado para a planilha (não passa pela proteção contra fórmula). */
export interface CsvNumber {
  number: string;
}

export type CsvCell = string | CsvNumber | null;

/** 123456 → "1234,56"; −1290 → "-12,90" (sem separador de milhar, que o Excel lê mal). */
export function csvMoney(cents: Cents): CsvNumber {
  const negative = cents < 0;
  const absolute = Math.abs(cents);
  const reais = Math.floor(absolute / 100);
  const centavos = String(absolute % 100).padStart(2, '0');
  return { number: `${negative ? '-' : ''}${String(reais)},${centavos}` };
}

/** 12000 → "12"; 1500 → "1,5". */
export function csvQuantity(qtyMilli: QtyMilli): CsvNumber {
  const absolute = Math.abs(qtyMilli);
  const rest = absolute % MILLI_PER_UNIT;
  const fraction = rest === 0 ? '' : `,${String(rest).padStart(3, '0').replace(/0+$/, '')}`;
  const whole = String((absolute - rest) / MILLI_PER_UNIT);
  return { number: `${qtyMilli < 0 ? '-' : ''}${whole}${fraction}` };
}

/** 2550 → "25,5"; `null` → vazio. */
export function csvPercent(bps: number | null): CsvCell {
  if (bps === null) return null;
  return {
    number: (bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2, useGrouping: false }),
  };
}

/** "2026-12-18" → "18/12/2026". */
export function csvDate(isoDate: string): CsvCell {
  return formatDate(isoDate);
}

function csvText(cell: CsvCell): string {
  if (cell === null) return '';
  let text = typeof cell === 'string' ? cell : cell.number;
  // Texto que começa como fórmula (nome de produto "=..."): o Excel não executa.
  if (typeof cell === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** A planilha inteira: cabeçalho e linhas, com o BOM para o Excel reconhecer os acentos. */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const lines = [header, ...rows].map((row) => row.map(csvText).join(';'));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** "lucro_2026-12-01_a_2026-12-20.csv"; de um dia só, "estoque_2026-12-20.csv". */
export function reportFileName(kind: string, period: ReportPeriod): string {
  const slug = kind
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (period.from === period.to) return `${slug}_${period.from}.csv`;
  return `${slug}_${period.from}_a_${period.to}.csv`;
}
