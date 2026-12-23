// Lucro do período. Lê só o que ficou congelado na venda:
// preço líquido, custo e taxa dos itens e pagamentos, e o desconto dos combos.
// - Venda: conta na data do caixa dela, mesmo se depois foi cancelada.
// - Devolução e cancelamento: contam na data do caixa em que foram feitos (resposta do
//   usuário). Tiram a receita devolvida e o custo das unidades; o que não voltou ao estoque
//   vira perda. A que voltou com outro custo (vendida sem estoque e já acertada) desfaz o
//   acerto da entrada: não é perda.
// - Taxa: a da venda fica, mesmo com o estorno.
// - Ajustes: perda, quebra, vencimento e falta na contagem são perdas; a sobra na contagem
//   é ganho. Zerar o negativo pendente na contagem não é ganho: aquelas unidades foram
//   vendidas de verdade, com o custo de referência. O estoque que a loja já tinha, contado pela
//   primeira vez, não é uma coisa nem outra (`kind`).
// - Número de vendas: a cancelada no mesmo dia não conta, nem na média.
// - Entrada que acerta o negativo: a diferença entre o custo de referência usado na
//   venda e o custo do lote entra no resultado.
import {
  marginOf,
  PAYMENT_METHODS,
  profitTotals,
  splitByMethod,
  type PaymentMethod,
  type ProfitTotals,
  type ReportPeriod,
} from '@pdv/domain';
import type { Database } from '../db/connection.ts';
import { COUNTED_SALES } from '../sales/counted-sales.ts';
import { periodInstants } from './period.ts';

export interface ProductProfit {
  productId: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  soldQtyMilli: number;
  returnedQtyMilli: number;
  /** Vendas líquidas (já com o desconto dos combos). */
  salesCents: number;
  refundsCents: number;
  revenueCents: number;
  /** Custo das vendas − custo das unidades devolvidas. */
  costCents: number;
  /** Lucro bruto (receita − custo). */
  profitCents: number;
  marginBps: number | null;
  /** Perdas do produto: ajustes e devoluções que não voltaram ao estoque. */
  lossCents: number;
}

export interface CategoryProfit {
  categoryId: number | null;
  name: string | null;
  revenueCents: number;
  costCents: number;
  profitCents: number;
  marginBps: number | null;
  lossCents: number;
}

export interface MethodProfit {
  method: PaymentMethod;
  salesCents: number;
  refundsCents: number;
  revenueCents: number;
  costCents: number;
  feesCents: number;
  /** Lucro depois das taxas. */
  profitCents: number;
}

export interface PromotionDiscount {
  promotionId: number;
  name: string;
  times: number;
  discountCents: number;
}

/** O que se vendeu com custo zero: conta inteiro como lucro. */
export interface WithoutCost {
  revenueCents: number;
  /** Algum destes produtos continua sem custo no cadastro. */
  stillMissing: boolean;
}

export interface ProfitReport {
  period: ReportPeriod;
  totals: ProfitTotals;
  withoutCost: WithoutCost;
  cancellationsCount: number;
  returnsCount: number;
  byProduct: ProductProfit[];
  byCategory: CategoryProfit[];
  byMethod: MethodProfit[];
  byPromotion: PromotionDiscount[];
}

const SALES = 'sales s WHERE s.business_date BETWEEN ? AND ?';
const RETURNS =
  'cash_sessions cs JOIN returns r ON r.cash_session_id = cs.id WHERE cs.business_date BETWEEN ? AND ?';
/** Na venda, o custo das unidades devolvidas que voltaram ao estoque (o resto é perda). */
const BACK_COST = '(ri.cost_cents * ri.restocked_qty_milli + ri.qty_milli / 2) / ri.qty_milli';

/**
 * Perdas e sobras dos ajustes, por produto. Só os movimentos de lote, e só os da baixa e da
 * contagem comum: zerar o negativo pendente (sem lote) não é perda nem ganho.
 *
 * `CROSS JOIN` diz ao SQLite por onde começar: pelos poucos ajustes do período. Sozinho, ele
 * lia todos os movimentos da loja, até para o lucro de um dia.
 */
export const ADJUSTED_SQL =
  'SELECT m.product_id AS id, ' +
  'sum(CASE WHEN m.cost_cents < 0 THEN -m.cost_cents ELSE 0 END) AS loss, ' +
  'sum(CASE WHEN m.cost_cents > 0 THEN m.cost_cents ELSE 0 END) AS gain ' +
  'FROM stock_adjustments a CROSS JOIN stock_movements m ON m.adjustment_id = a.id ' +
  "WHERE a.at >= ? AND a.at < ? AND a.kind IS NULL AND m.type = 'adjustment' " +
  'AND m.lot_id IS NOT NULL ' +
  'GROUP BY m.product_id';

/** Acertos do vendido sem estoque: a diferença de custo e quantas unidades, pelo índice da 0013. */
export const SETTLED_SQL =
  'SELECT product_id AS id, sum(cost_cents) AS cost, ' +
  'sum(CASE WHEN lot_id IS NULL THEN qty_milli ELSE 0 END) AS qty FROM stock_movements ' +
  "WHERE type = 'settlement' AND at >= ? AND at < ? GROUP BY product_id";

interface ProductBucket {
  soldQtyMilli: number;
  returnedQtyMilli: number;
  salesCents: number;
  refundsCents: number;
  salesCostCents: number;
  returnedCostCents: number;
  returnLossCents: number;
  adjustmentLossCents: number;
  /** Vendido com custo zero, já sem o devolvido e o que uma entrada do período acertou. */
  freeCents: number;
  freeQtyMilli: number;
  settledQtyMilli: number;
}

function emptyBucket(): ProductBucket {
  return {
    soldQtyMilli: 0,
    returnedQtyMilli: 0,
    salesCents: 0,
    refundsCents: 0,
    salesCostCents: 0,
    returnedCostCents: 0,
    returnLossCents: 0,
    adjustmentLossCents: 0,
    freeCents: 0,
    freeQtyMilli: 0,
    settledQtyMilli: 0,
  };
}

interface ProductTotals {
  buckets: Map<number, ProductBucket>;
  gainsCents: number;
  settlementCents: number;
}

/** Vendas, devoluções e ajustes de cada produto no período. */
function productTotals(db: Database, period: ReportPeriod): ProductTotals {
  const buckets = new Map<number, ProductBucket>();
  const bucket = (id: number): ProductBucket => {
    let found = buckets.get(id);
    if (found === undefined) {
      found = emptyBucket();
      buckets.set(id, found);
    }
    return found;
  };
  const dates = [period.from, period.to];

  const sold = db
    .prepare(
      'SELECT i.product_id AS id, sum(i.qty_milli) AS qty, sum(i.net_cents) AS net, ' +
        'sum(i.cost_cents) AS cost, ' +
        'sum(CASE WHEN i.cost_cents = 0 THEN i.net_cents ELSE 0 END) AS free, ' +
        'sum(CASE WHEN i.cost_cents = 0 THEN i.qty_milli ELSE 0 END) AS freeQty ' +
        `FROM ${SALES.replace('WHERE', 'JOIN sale_items i ON i.sale_id = s.id WHERE')} ` +
        'GROUP BY i.product_id',
    )
    .all(...dates) as {
    id: number;
    qty: number;
    net: number;
    cost: number;
    free: number;
    freeQty: number;
  }[];
  for (const row of sold) {
    const item = bucket(row.id);
    item.soldQtyMilli = row.qty;
    item.salesCents = row.net;
    item.salesCostCents = row.cost;
    item.freeCents = row.free;
    item.freeQtyMilli = row.freeQty;
  }

  let settlementCents = 0;
  const returned = db
    .prepare(
      'SELECT si.product_id AS id, sum(ri.qty_milli) AS qty, sum(ri.refund_cents) AS refund, ' +
        `sum(ri.cost_cents) AS cost, sum(ri.cost_cents - ${BACK_COST}) AS loss, ` +
        `sum(ri.restocked_cost_cents - ${BACK_COST}) AS settled, ` +
        'sum(CASE WHEN si.cost_cents = 0 THEN ri.refund_cents ELSE 0 END) AS free, ' +
        'sum(CASE WHEN si.cost_cents = 0 THEN ri.qty_milli ELSE 0 END) AS freeQty ' +
        `FROM ${RETURNS.replace(
          'WHERE',
          'JOIN return_items ri ON ri.return_id = r.id JOIN sale_items si ON si.id = ri.sale_item_id WHERE',
        )} GROUP BY si.product_id`,
    )
    .all(...dates) as {
    id: number;
    qty: number;
    refund: number;
    cost: number;
    loss: number;
    settled: number;
    free: number;
    freeQty: number;
  }[];
  for (const row of returned) {
    settlementCents += row.settled;
    const item = bucket(row.id);
    item.freeCents -= row.free;
    item.freeQtyMilli -= row.freeQty;
    item.returnedQtyMilli = row.qty;
    item.refundsCents = row.refund;
    item.returnedCostCents = row.cost;
    item.returnLossCents = row.loss;
  }

  const { start, end } = periodInstants(db, period);
  const adjusted = db.prepare(ADJUSTED_SQL).all(start, end) as {
    id: number;
    loss: number;
    gain: number;
  }[];
  let gainsCents = 0;
  for (const row of adjusted) {
    if (row.loss > 0) bucket(row.id).adjustmentLossCents = row.loss;
    gainsCents += row.gain;
  }

  // Custo de referência da venda sem estoque − custo do lote que acertou o negativo: na
  // entrada, na contagem que abate o negativo nos lotes que existem e, ao contrário, no
  // dia em que a entrada foi desfeita.
  const settled = db.prepare(SETTLED_SQL).all(start, end) as {
    id: number;
    cost: number;
    qty: number;
  }[];
  for (const row of settled) {
    settlementCents += row.cost;
    const item = buckets.get(row.id);
    if (item !== undefined) item.settledQtyMilli = row.qty;
  }

  return { buckets, gainsCents, settlementCents };
}

/**
 * O que ainda está sem custo nesta conta. O acerto da entrada começa pelas vendas mais antigas:
 * o que ele acertou no mesmo período já tem o custo, na linha dele.
 */
function withoutCost(db: Database, buckets: Map<number, ProductBucket>): WithoutCost {
  const refCost = db.prepare('SELECT ref_cost FROM products WHERE id = ?');
  const result: WithoutCost = { revenueCents: 0, stillMissing: false };
  for (const [productId, item] of buckets) {
    const left = item.freeQtyMilli - Math.max(0, item.settledQtyMilli);
    if (left <= 0 || item.freeCents <= 0) continue;
    result.revenueCents += Math.round((item.freeCents / item.freeQtyMilli) * left);
    const product = refCost.get(productId) as { ref_cost: number } | undefined;
    if (product?.ref_cost === 0) result.stillMissing = true;
  }
  return result;
}

interface ProductInfo {
  name: string;
  categoryId: number | null;
  categoryName: string | null;
}

function productInfo(db: Database): Map<number, ProductInfo> {
  const rows = db
    .prepare(
      'SELECT p.id, p.name, p.category_id, c.name AS category_name FROM products p ' +
        'LEFT JOIN categories c ON c.id = p.category_id',
    )
    .all() as {
    id: number;
    name: string;
    category_id: number | null;
    category_name: string | null;
  }[];
  return new Map(
    rows.map((row) => [
      row.id,
      { name: row.name, categoryId: row.category_id, categoryName: row.category_name },
    ]),
  );
}

/**
 * Lucro de cada produto vendido no período, da maior receita para a menor. O que só teve baixa
 * no estoque fica fora: aparecia em "Mais vendidos" sem ter vendido nada.
 */
export function productProfits(db: Database, period: ReportPeriod): ProductProfit[] {
  return toProductProfits(db, productTotals(db, period).buckets).filter(
    (row) => row.soldQtyMilli > 0 || row.returnedQtyMilli > 0,
  );
}

function toProductProfits(db: Database, buckets: Map<number, ProductBucket>): ProductProfit[] {
  const info = productInfo(db);
  const rows: ProductProfit[] = [];
  for (const [productId, item] of buckets) {
    const product = info.get(productId);
    const revenueCents = item.salesCents - item.refundsCents;
    const costCents = item.salesCostCents - item.returnedCostCents;
    const profitCents = revenueCents - costCents;
    rows.push({
      productId,
      name: product?.name ?? `Produto ${String(productId)}`,
      categoryId: product?.categoryId ?? null,
      categoryName: product?.categoryName ?? null,
      soldQtyMilli: item.soldQtyMilli,
      returnedQtyMilli: item.returnedQtyMilli,
      salesCents: item.salesCents,
      refundsCents: item.refundsCents,
      revenueCents,
      costCents,
      profitCents,
      marginBps: marginOf(profitCents, revenueCents),
      lossCents: item.returnLossCents + item.adjustmentLossCents,
    });
  }
  return rows.sort(
    (a, b) => b.revenueCents - a.revenueCents || a.name.localeCompare(b.name, 'pt-BR'),
  );
}

function byCategory(products: readonly ProductProfit[]): CategoryProfit[] {
  const groups = new Map<number | null, CategoryProfit>();
  for (const product of products) {
    const group = groups.get(product.categoryId) ?? {
      categoryId: product.categoryId,
      name: product.categoryName,
      revenueCents: 0,
      costCents: 0,
      profitCents: 0,
      marginBps: null,
      lossCents: 0,
    };
    group.revenueCents += product.revenueCents;
    group.costCents += product.costCents;
    group.profitCents += product.profitCents;
    group.lossCents += product.lossCents;
    groups.set(product.categoryId, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, marginBps: marginOf(group.profitCents, group.revenueCents) }))
    .sort((a, b) => b.revenueCents - a.revenueCents);
}

/**
 * Cada forma de pagamento: o que entrou, o que foi reembolsado nela, o custo na proporção
 * do valor (venda com pagamento misto divide o custo entre as formas) e as taxas.
 */
function byMethod(
  db: Database,
  period: ReportPeriod,
  salesCostCents: number,
  returnedCostCents: number,
): MethodProfit[] {
  const dates = [period.from, period.to];
  const paid = db
    .prepare(
      'SELECT p.method, sum(p.amount_cents) AS amount, sum(p.fee_cents) AS fee, ' +
        'sum(s.cost_cents * p.amount_cents * 1.0 / s.total_cents) AS cost_weight ' +
        `FROM ${SALES.replace('WHERE', 'JOIN sale_payments p ON p.sale_id = s.id WHERE')} ` +
        'GROUP BY p.method',
    )
    .all(...dates) as { method: PaymentMethod; amount: number; fee: number; cost_weight: number }[];
  const refunded = db
    .prepare(
      'SELECT rr.method, sum(rr.amount_cents) AS amount, ' +
        'sum(rc.cost * rr.amount_cents * 1.0 / r.refund_cents) AS cost_weight ' +
        `FROM ${RETURNS.replace(
          'WHERE',
          'JOIN return_refunds rr ON rr.return_id = r.id ' +
            'JOIN (SELECT return_id, sum(cost_cents) AS cost FROM return_items GROUP BY return_id) rc ' +
            'ON rc.return_id = r.id WHERE r.refund_cents > 0 AND',
        )} GROUP BY rr.method`,
    )
    .all(...dates) as { method: PaymentMethod; amount: number; cost_weight: number }[];

  const weights = (rows: readonly { method: PaymentMethod; cost_weight: number }[]) => {
    const result: Partial<Record<PaymentMethod, number>> = {};
    for (const row of rows) result[row.method] = row.cost_weight;
    // Devolução sem reembolso (valor zero): o custo fica no dinheiro.
    return Object.keys(result).length === 0 ? { cash: 1 } : result;
  };
  const salesCost = splitByMethod(salesCostCents, weights(paid), PAYMENT_METHODS);
  const returnedCost = splitByMethod(returnedCostCents, weights(refunded), PAYMENT_METHODS);

  return PAYMENT_METHODS.map((method) => {
    const sale = paid.find((row) => row.method === method);
    const refund = refunded.find((row) => row.method === method);
    const salesCents = sale?.amount ?? 0;
    const refundsCents = refund?.amount ?? 0;
    const costCents = salesCost[method] - returnedCost[method];
    const feesCents = sale?.fee ?? 0;
    const revenueCents = salesCents - refundsCents;
    return {
      method,
      salesCents,
      refundsCents,
      revenueCents,
      costCents,
      feesCents,
      profitCents: revenueCents - costCents - feesCents,
    };
  }).filter((row) => row.salesCents !== 0 || row.refundsCents !== 0);
}

/** O relatório de lucro inteiro do período. */
export function profitReport(db: Database, period: ReportPeriod): ProfitReport {
  const dates = [period.from, period.to];
  const sales = db
    .prepare(
      `SELECT ${COUNTED_SALES}, coalesce(sum(s.gross_cents), 0) AS gross, ` +
        'coalesce(sum(s.discount_cents), 0) AS discount, coalesce(sum(s.cost_cents), 0) AS cost, ' +
        `coalesce((SELECT sum(p.fee_cents) FROM ${SALES.replace(
          'WHERE',
          'JOIN sale_payments p ON p.sale_id = s.id WHERE',
        )}), 0) AS fees FROM ${SALES}`,
    )
    .get(...dates, ...dates) as {
    count: number;
    cancelled: number;
    gross: number;
    discount: number;
    cost: number;
    fees: number;
  };
  const kinds = db
    .prepare(`SELECT r.kind, count(*) AS count FROM ${RETURNS} GROUP BY r.kind`)
    .all(...dates) as { kind: 'cancellation' | 'return'; count: number }[];

  const totals = productTotals(db, period);
  const sum = (pick: (item: ProductBucket) => number): number =>
    [...totals.buckets.values()].reduce((acc, item) => acc + pick(item), 0);
  const refundsCents = sum((item) => item.refundsCents);
  const returnedCostCents = sum((item) => item.returnedCostCents);
  const products = toProductProfits(db, totals.buckets);

  const promotions = db
    .prepare(
      'SELECT sp.promotion_id AS id, p.name, sum(sp.times) AS times, sum(sp.discount_cents) AS discount ' +
        `FROM ${SALES.replace(
          'WHERE',
          'JOIN sale_promotions sp ON sp.sale_id = s.id JOIN promotions p ON p.id = sp.promotion_id WHERE',
        )} GROUP BY sp.promotion_id ORDER BY discount DESC, sp.promotion_id`,
    )
    .all(...dates) as { id: number; name: string; times: number; discount: number }[];

  return {
    period,
    totals: profitTotals({
      grossCents: sales.gross,
      discountCents: sales.discount,
      refundsCents,
      salesCostCents: sales.cost,
      returnedCostCents,
      returnLossCents: sum((item) => item.returnLossCents),
      feesCents: sales.fees,
      adjustmentLossCents: sum((item) => item.adjustmentLossCents),
      gainsCents: totals.gainsCents,
      settlementCents: totals.settlementCents,
      salesCount: sales.count,
      cancelledCents: sales.cancelled,
    }),
    withoutCost: withoutCost(db, totals.buckets),
    cancellationsCount: kinds.find((row) => row.kind === 'cancellation')?.count ?? 0,
    returnsCount: kinds.find((row) => row.kind === 'return')?.count ?? 0,
    byProduct: products,
    byCategory: byCategory(products),
    byMethod: byMethod(db, period, sales.cost, returnedCostCents),
    byPromotion: promotions.map((row) => ({
      promotionId: row.id,
      name: row.name,
      times: row.times,
      discountCents: row.discount,
    })),
  };
}
