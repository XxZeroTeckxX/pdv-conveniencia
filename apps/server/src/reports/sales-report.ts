// Vendas por período: por dia até 62 dias, por mês acima. Cada linha tem
// as vendas da data do caixa e as devoluções feitas nela, o custo, o
// lucro bruto e as taxas. Dia ou mês sem movimento aparece com zero.
import {
  addDays,
  averageTicket,
  groupingFor,
  marginOf,
  type ReportGrouping,
  type ReportPeriod,
} from '@pdv/domain';
import type { Database } from '../db/connection.ts';
import { COUNTED_SALES } from '../sales/counted-sales.ts';

export interface SalesPeriodRow {
  /** "2026-12-18" (dia) ou "2026-12" (mês). */
  key: string;
  salesCount: number;
  grossCents: number;
  discountCents: number;
  salesCents: number;
  refundsCents: number;
  revenueCents: number;
  costCents: number;
  /** Lucro bruto: receita − custo. */
  profitCents: number;
  marginBps: number | null;
  feesCents: number;
  profitAfterFeesCents: number;
  averageTicketCents: number | null;
}

export interface SalesPeriodReport {
  period: ReportPeriod;
  grouping: ReportGrouping;
  rows: SalesPeriodRow[];
  totals: SalesPeriodRow;
}

interface Bucket {
  salesCount: number;
  cancelledCents: number;
  grossCents: number;
  discountCents: number;
  salesCostCents: number;
  refundsCents: number;
  returnedCostCents: number;
  feesCents: number;
}

function zero(): Bucket {
  return {
    salesCount: 0,
    cancelledCents: 0,
    grossCents: 0,
    discountCents: 0,
    salesCostCents: 0,
    refundsCents: 0,
    returnedCostCents: 0,
    feesCents: 0,
  };
}

function toRow(key: string, item: Bucket): SalesPeriodRow {
  const salesCents = item.grossCents - item.discountCents;
  const revenueCents = salesCents - item.refundsCents;
  const costCents = item.salesCostCents - item.returnedCostCents;
  const profitCents = revenueCents - costCents;
  return {
    key,
    salesCount: item.salesCount,
    grossCents: item.grossCents,
    discountCents: item.discountCents,
    salesCents,
    refundsCents: item.refundsCents,
    revenueCents,
    costCents,
    profitCents,
    marginBps: marginOf(profitCents, revenueCents),
    feesCents: item.feesCents,
    profitAfterFeesCents: profitCents - item.feesCents,
    averageTicketCents: averageTicket(salesCents, item.cancelledCents, item.salesCount),
  };
}

/** Todas as chaves do período, em ordem. */
function keysOf(period: ReportPeriod, grouping: ReportGrouping): string[] {
  const keys: string[] = [];
  for (let day = period.from; day <= period.to; day = addDays(day, 1)) {
    const key = grouping === 'day' ? day : day.slice(0, 7);
    if (keys.at(-1) !== key) keys.push(key);
  }
  return keys;
}

export function salesByPeriod(db: Database, period: ReportPeriod): SalesPeriodReport {
  const grouping = groupingFor(period);
  const key = (column: string): string => (grouping === 'day' ? column : `substr(${column}, 1, 7)`);
  const dates = [period.from, period.to];
  const buckets = new Map(keysOf(period, grouping).map((item) => [item, zero()]));
  const at = (item: string): Bucket => {
    let found = buckets.get(item);
    if (found === undefined) {
      found = zero();
      buckets.set(item, found);
    }
    return found;
  };

  const sales = db
    .prepare(
      `SELECT ${key('s.business_date')} AS key, ${COUNTED_SALES}, sum(s.gross_cents) AS gross, ` +
        'sum(s.discount_cents) AS discount, sum(s.cost_cents) AS cost FROM sales s ' +
        'WHERE s.business_date BETWEEN ? AND ? GROUP BY 1',
    )
    .all(...dates) as {
    key: string;
    count: number;
    cancelled: number;
    gross: number;
    discount: number;
    cost: number;
  }[];
  for (const row of sales) {
    const item = at(row.key);
    item.salesCount = row.count;
    item.cancelledCents = row.cancelled;
    item.grossCents = row.gross;
    item.discountCents = row.discount;
    item.salesCostCents = row.cost;
  }

  const fees = db
    .prepare(
      `SELECT ${key('s.business_date')} AS key, sum(p.fee_cents) AS fee FROM sales s ` +
        'JOIN sale_payments p ON p.sale_id = s.id WHERE s.business_date BETWEEN ? AND ? GROUP BY 1',
    )
    .all(...dates) as { key: string; fee: number }[];
  for (const row of fees) at(row.key).feesCents = row.fee;

  const returned = db
    .prepare(
      `SELECT ${key('cs.business_date')} AS key, sum(ri.refund_cents) AS refund, ` +
        'sum(ri.cost_cents) AS cost FROM cash_sessions cs ' +
        'JOIN returns r ON r.cash_session_id = cs.id JOIN return_items ri ON ri.return_id = r.id ' +
        'WHERE cs.business_date BETWEEN ? AND ? GROUP BY 1',
    )
    .all(...dates) as { key: string; refund: number; cost: number }[];
  for (const row of returned) {
    const item = at(row.key);
    item.refundsCents = row.refund;
    item.returnedCostCents = row.cost;
  }

  const total = zero();
  const rows = [...buckets.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([item, values]) => {
      for (const field of Object.keys(total) as (keyof Bucket)[]) total[field] += values[field];
      return toRow(item, values);
    });
  return { period, grouping, rows, totals: toRow('total', total) };
}
