// Contas do caixa: o que entrou e saiu da gaveta e o valor esperado.
// As vendas e os reembolsos entram só em `salesFlow`, sem mexer no resto.
// Venda cancelada depois continua aqui: o dinheiro entrou; o reembolso sai à parte.
import {
  expectedCashCents,
  PAYMENT_METHODS,
  type CashMovementType,
  type PaymentMethod,
  type ReturnKind,
} from '@pdv/domain';
import type { Database } from '../db/connection.ts';
import { COUNTED_SALES } from '../sales/counted-sales.ts';

export interface CashMovement {
  id: number;
  type: CashMovementType;
  amountCents: number;
  reason: string;
  actor: string;
  at: string;
  reversedAt: string | null;
  reversedBy: string | null;
}

export interface CashSummary {
  openingFloatCents: number;
  /** Dinheiro recebido nas vendas. */
  cashReceivedCents: number;
  /** Troco dado nas vendas. */
  changeCents: number;
  /** Reembolsos em dinheiro. */
  cashRefundsCents: number;
  withdrawalsCents: number;
  suppliesCents: number;
  /** Fundo + recebido − troco − reembolsos − sangrias + suprimentos (agora). */
  expectedCashCents: number;
  /** Total das vendas por forma de pagamento. */
  salesByMethod: Record<PaymentMethod, number>;
  /** Sem as canceladas neste caixa. */
  salesCount: number;
  salesTotalCents: number;
  /** Reembolsos feitos neste caixa, por forma. */
  refundsByMethod: Record<PaymentMethod, number>;
  refundsTotalCents: number;
  /** Vendas menos reembolsos, por forma: o que se confere com a maquininha e o banco. */
  netByMethod: Record<PaymentMethod, number>;
}

interface SalesFlow {
  cashReceivedCents: number;
  changeCents: number;
  cashRefundsCents: number;
  salesByMethod: Record<PaymentMethod, number>;
  salesCount: number;
  salesTotalCents: number;
  refundsByMethod: Record<PaymentMethod, number>;
  refundsTotalCents: number;
}

function zeroByMethod(): Record<PaymentMethod, number> {
  return Object.fromEntries(PAYMENT_METHODS.map((method) => [method, 0])) as Record<
    PaymentMethod,
    number
  >;
}

/**
 * O que as vendas do caixa movimentaram, pelos pagamentos: dinheiro entregue, troco e o
 * que ficou em cada forma. Os reembolsos contam no caixa em que foram feitos,
 * mesmo quando a venda é de outro dia.
 */
function salesFlow(db: Database, sessionId: number): SalesFlow {
  const salesByMethod = zeroByMethod();
  let cashReceivedCents = 0;
  let changeCents = 0;
  const rows = db
    .prepare(
      'SELECT p.method, sum(p.amount_cents) AS amount, sum(p.tendered_cents) AS tendered, ' +
        'sum(p.change_cents) AS change FROM sale_payments p JOIN sales s ON s.id = p.sale_id ' +
        'WHERE s.cash_session_id = ? GROUP BY p.method',
    )
    .all(sessionId) as {
    method: PaymentMethod;
    amount: number;
    tendered: number;
    change: number;
  }[];
  for (const row of rows) {
    salesByMethod[row.method] = row.amount;
    if (row.method === 'cash') {
      cashReceivedCents = row.tendered;
      changeCents = row.change;
    }
  }
  const totals = db
    .prepare(
      `SELECT ${COUNTED_SALES}, coalesce(sum(s.total_cents), 0) AS total FROM sales s WHERE s.cash_session_id = ?`,
    )
    .get(sessionId) as { count: number; total: number };
  const refundsByMethod = zeroByMethod();
  for (const row of db
    .prepare(
      'SELECT f.method, sum(f.amount_cents) AS amount FROM return_refunds f ' +
        'JOIN returns r ON r.id = f.return_id WHERE r.cash_session_id = ? GROUP BY f.method',
    )
    .all(sessionId) as { method: PaymentMethod; amount: number }[]) {
    refundsByMethod[row.method] = row.amount;
  }
  return {
    cashReceivedCents,
    changeCents,
    cashRefundsCents: refundsByMethod.cash,
    salesByMethod,
    salesCount: totals.count,
    salesTotalCents: totals.total,
    refundsByMethod,
    refundsTotalCents: PAYMENT_METHODS.reduce((sum, method) => sum + refundsByMethod[method], 0),
  };
}

interface MovementRow {
  id: number;
  type: CashMovementType;
  amount_cents: number;
  reason: string;
  actor: string;
  at: string;
  reversed_at: string | null;
  reversed_by: string | null;
}

/** Sangrias e suprimentos do caixa, na ordem em que foram lançados. */
export function listCashMovements(db: Database, sessionId: number): CashMovement[] {
  const rows = db
    .prepare(
      'SELECT id, type, amount_cents, reason, actor, at, reversed_at, reversed_by ' +
        'FROM cash_movements WHERE cash_session_id = ? ORDER BY id',
    )
    .all(sessionId) as unknown as MovementRow[];
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    amountCents: row.amount_cents,
    reason: row.reason,
    actor: row.actor,
    at: row.at,
    reversedAt: row.reversed_at,
    reversedBy: row.reversed_by,
  }));
}

/** Devolução feita neste caixa, de uma venda de outro dia. */
export interface OtherDayReturn {
  id: number;
  saleId: number;
  /** Data do caixa da venda. */
  saleBusinessDate: string;
  kind: ReturnKind;
  at: string;
  actor: string;
  refundCents: number;
  refunds: { method: PaymentMethod; amountCents: number }[];
}

/**
 * As devoluções de vendas de outros dias, da mais nova para a mais antiga. A venda não está
 * na lista deste caixa, e sem elas nada explicava o que saiu dele.
 */
export function listOtherDayReturns(db: Database, sessionId: number): OtherDayReturn[] {
  const rows = db
    .prepare(
      'SELECT r.id, r.sale_id, s.business_date, r.kind, r.at, r.actor, r.refund_cents ' +
        'FROM returns r JOIN sales s ON s.id = r.sale_id ' +
        'WHERE r.cash_session_id = ? AND s.cash_session_id <> r.cash_session_id ORDER BY r.id DESC',
    )
    .all(sessionId) as {
    id: number;
    sale_id: number;
    business_date: string;
    kind: ReturnKind;
    at: string;
    actor: string;
    refund_cents: number;
  }[];
  const refunds = db.prepare(
    'SELECT method, amount_cents FROM return_refunds WHERE return_id = ? ORDER BY id',
  );
  return rows.map((row) => ({
    id: row.id,
    saleId: row.sale_id,
    saleBusinessDate: row.business_date,
    kind: row.kind,
    at: row.at,
    actor: row.actor,
    refundCents: row.refund_cents,
    refunds: (refunds.all(row.id) as { method: PaymentMethod; amount_cents: number }[]).map(
      (refund) => ({ method: refund.method, amountCents: refund.amount_cents }),
    ),
  }));
}

/** As contas do caixa agora. O que foi desfeito não conta. */
export function cashSummary(db: Database, sessionId: number): CashSummary {
  const session = db
    .prepare('SELECT opening_float_cents FROM cash_sessions WHERE id = ?')
    .get(sessionId) as { opening_float_cents: number } | undefined;
  if (session === undefined) throw new RangeError(`Caixa ${String(sessionId)} não existe`);
  const totals = db
    .prepare(
      "SELECT coalesce(sum(CASE WHEN type = 'withdrawal' THEN amount_cents END), 0) AS withdrawals, " +
        "coalesce(sum(CASE WHEN type = 'supply' THEN amount_cents END), 0) AS supplies " +
        'FROM cash_movements WHERE cash_session_id = ? AND reversed_at IS NULL',
    )
    .get(sessionId) as { withdrawals: number; supplies: number };
  const sales = salesFlow(db, sessionId);
  const flow = {
    openingFloatCents: session.opening_float_cents,
    cashReceivedCents: sales.cashReceivedCents,
    changeCents: sales.changeCents,
    cashRefundsCents: sales.cashRefundsCents,
    withdrawalsCents: totals.withdrawals,
    suppliesCents: totals.supplies,
  };
  return {
    ...flow,
    expectedCashCents: expectedCashCents(flow),
    salesByMethod: sales.salesByMethod,
    salesCount: sales.salesCount,
    salesTotalCents: sales.salesTotalCents,
    refundsByMethod: sales.refundsByMethod,
    refundsTotalCents: sales.refundsTotalCents,
    netByMethod: Object.fromEntries(
      PAYMENT_METHODS.map((method) => [
        method,
        sales.salesByMethod[method] - sales.refundsByMethod[method],
      ]),
    ) as Record<PaymentMethod, number>,
  };
}
