// Fechamentos de caixa do período: cada caixa com as vendas, os
// reembolsos, sangrias e suprimentos, o dinheiro esperado e o contado, e a conferência de
// Pix e cartão; no fim, os totais e quanto sobrou ou faltou. Usa as mesmas contas da tela
// do caixa.
import type { ReportPeriod } from '@pdv/domain';
import { getCashReport, type CashReport, type CheckedMethod } from '../cash/sessions.ts';
import type { Database } from '../db/connection.ts';

export interface ClosingRow {
  sessionId: number;
  businessDate: string;
  status: 'open' | 'closed';
  openedBy: string;
  closedBy: string | null;
  salesCount: number;
  salesTotalCents: number;
  refundsTotalCents: number;
  withdrawalsCents: number;
  suppliesCents: number;
  /** No fechamento; com o caixa aberto, o de agora. */
  expectedCashCents: number;
  countedCashCents: number | null;
  /** Contado − esperado: positivo é sobra; negativo, falta. */
  differenceCents: number | null;
  /** Vendas menos reembolsos de cada forma, e o que a maquininha ou o banco mostrou. */
  methods: Record<CheckedMethod, { systemCents: number; checkedCents: number | null }>;
}

export interface ClosingsReport {
  period: ReportPeriod;
  rows: ClosingRow[];
  totals: {
    sessions: number;
    salesTotalCents: number;
    refundsTotalCents: number;
    withdrawalsCents: number;
    suppliesCents: number;
    overCents: number;
    shortCents: number;
    differenceCents: number;
  };
}

/** Pix e cartão: do fechamento; com o caixa aberto, as contas de agora (sem conferência). */
function methodTotals(
  report: CashReport,
  method: CheckedMethod,
): { systemCents: number; checkedCents: number | null } {
  const closing = report.session.closing;
  return {
    systemCents: closing?.totals[method] ?? report.summary.netByMethod[method],
    checkedCents: closing?.checked[method] ?? null,
  };
}

export function closingsReport(db: Database, period: ReportPeriod, now: Date): ClosingsReport {
  const ids = db
    .prepare(
      'SELECT id FROM cash_sessions WHERE business_date BETWEEN ? AND ? ORDER BY business_date',
    )
    .all(period.from, period.to) as { id: number }[];
  const rows: ClosingRow[] = [];
  for (const { id } of ids) {
    const report = getCashReport(db, id, now);
    if (report === null) continue;
    const { session, summary } = report;
    const closing = session.closing;
    rows.push({
      sessionId: session.id,
      businessDate: session.businessDate,
      status: session.status,
      openedBy: session.openedBy,
      closedBy: closing?.closedBy ?? null,
      salesCount: summary.salesCount,
      salesTotalCents: summary.salesTotalCents,
      refundsTotalCents: summary.refundsTotalCents,
      withdrawalsCents: summary.withdrawalsCents,
      suppliesCents: summary.suppliesCents,
      expectedCashCents: closing?.expectedCashCents ?? summary.expectedCashCents,
      countedCashCents: closing?.countedCashCents ?? null,
      differenceCents: closing?.differenceCents ?? null,
      methods: {
        pix: methodTotals(report, 'pix'),
        debit: methodTotals(report, 'debit'),
        credit: methodTotals(report, 'credit'),
      },
    });
  }
  const sum = (pick: (row: ClosingRow) => number): number =>
    rows.reduce((acc, row) => acc + pick(row), 0);
  return {
    period,
    rows,
    totals: {
      sessions: rows.length,
      salesTotalCents: sum((row) => row.salesTotalCents),
      refundsTotalCents: sum((row) => row.refundsTotalCents),
      withdrawalsCents: sum((row) => row.withdrawalsCents),
      suppliesCents: sum((row) => row.suppliesCents),
      overCents: sum((row) => Math.max(0, row.differenceCents ?? 0)),
      shortCents: sum((row) => Math.min(0, row.differenceCents ?? 0)),
      differenceCents: sum((row) => row.differenceCents ?? 0),
    },
  };
}
