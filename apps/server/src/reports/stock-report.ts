// Relatórios de estoque: o valor do estoque, a validade e a margem
// cadastrada. O saldo é a soma das movimentações; o negativo pendente (sem lote)
// não tem valor de estoque: são unidades já vendidas que esperam a entrada.
import {
  addDays,
  expiryStatus,
  marginBps,
  multiplyByQuantity,
  storeDate,
  type ExpiryStatus,
} from '@pdv/domain';
import type { Database } from '../db/connection.ts';

export interface StockValueRow {
  productId: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  active: boolean;
  qtyMilli: number;
  /** Custo das unidades nos lotes (o que foi pago por elas). */
  costCents: number;
  /** As mesmas unidades pelo preço de venda de hoje (por unidade). */
  saleValueCents: number;
}

export interface StockValueGroup {
  categoryId: number | null;
  name: string | null;
  productsCount: number;
  costCents: number;
  saleValueCents: number;
}

export interface StockValueReport {
  /** Quando foi feita a conta: a planilha dizia o valor, e não de que dia. */
  at: string;
  totals: { productsCount: number; costCents: number; saleValueCents: number };
  byCategory: StockValueGroup[];
  products: StockValueRow[];
}

/** Valor do estoque de agora, pelo custo e pelo preço de venda. */
export function stockValue(db: Database, now: Date): StockValueReport {
  const rows = db
    .prepare(
      'SELECT b.product_id, b.qty, b.cost, p.name, p.active, p.price_cents, p.category_id, ' +
        'c.name AS category_name FROM (' +
        'SELECT product_id, sum(qty_milli) AS qty, sum(cost_cents) AS cost FROM stock_movements ' +
        'WHERE lot_id IS NOT NULL GROUP BY product_id HAVING sum(qty_milli) > 0) b ' +
        'JOIN products p ON p.id = b.product_id LEFT JOIN categories c ON c.id = p.category_id ' +
        'ORDER BY b.cost DESC, p.search_name',
    )
    .all() as {
    product_id: number;
    qty: number;
    cost: number;
    name: string;
    active: number;
    price_cents: number;
    category_id: number | null;
    category_name: string | null;
  }[];
  const products = rows.map((row) => ({
    productId: row.product_id,
    name: row.name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    active: row.active === 1,
    qtyMilli: row.qty,
    costCents: row.cost,
    saleValueCents: multiplyByQuantity(row.price_cents, row.qty),
  }));
  const groups = new Map<number | null, StockValueGroup>();
  for (const product of products) {
    const group = groups.get(product.categoryId) ?? {
      categoryId: product.categoryId,
      name: product.categoryName,
      productsCount: 0,
      costCents: 0,
      saleValueCents: 0,
    };
    group.productsCount += 1;
    group.costCents += product.costCents;
    group.saleValueCents += product.saleValueCents;
    groups.set(product.categoryId, group);
  }
  return {
    at: now.toISOString(),
    totals: {
      productsCount: products.length,
      costCents: products.reduce((sum, item) => sum + item.costCents, 0),
      saleValueCents: products.reduce((sum, item) => sum + item.saleValueCents, 0),
    },
    byCategory: [...groups.values()].sort((a, b) => b.costCents - a.costCents),
    products,
  };
}

export interface ExpiryRow {
  lotId: number;
  productId: number;
  productName: string;
  expiryDate: string;
  status: Exclude<ExpiryStatus, 'ok'>;
  qtyMilli: number;
  /** Custo das unidades do lote que ainda estão no estoque (o que se perde se vencer). */
  costCents: number;
}

export interface ExpiryReport {
  today: string;
  days: number;
  totals: { lots: number; expiredCostCents: number; expiringCostCents: number };
  lots: ExpiryRow[];
}

/** Lotes com saldo vencidos ou que vencem em até `days` dias, do que vence antes. */
export function expiryReport(db: Database, now: Date, days: number): ExpiryReport {
  const today = storeDate(now);
  const rows = db
    .prepare(
      'SELECT l.id, l.product_id, p.name, l.expiry_date, sum(m.qty_milli) AS qty, ' +
        'sum(m.cost_cents) AS cost FROM stock_lots l JOIN products p ON p.id = l.product_id ' +
        'JOIN stock_movements m ON m.product_id = l.product_id AND m.lot_id = l.id ' +
        'WHERE p.tracks_expiry = 1 AND l.expiry_date IS NOT NULL AND l.expiry_date <= ? ' +
        'GROUP BY l.id HAVING sum(m.qty_milli) > 0 ORDER BY l.expiry_date, p.search_name, l.id',
    )
    .all(addDays(today, days)) as {
    id: number;
    product_id: number;
    name: string;
    expiry_date: string;
    qty: number;
    cost: number;
  }[];
  const lots = rows.map((row) => ({
    lotId: row.id,
    productId: row.product_id,
    productName: row.name,
    expiryDate: row.expiry_date,
    status: expiryStatus(row.expiry_date, today, days) === 'expired' ? 'expired' : 'expiring',
    qtyMilli: row.qty,
    costCents: row.cost,
  })) satisfies ExpiryRow[];
  return {
    today,
    days,
    totals: {
      lots: lots.length,
      expiredCostCents: lots
        .filter((lot) => lot.status === 'expired')
        .reduce((sum, lot) => sum + lot.costCents, 0),
      expiringCostCents: lots
        .filter((lot) => lot.status === 'expiring')
        .reduce((sum, lot) => sum + lot.costCents, 0),
    },
    lots,
  };
}

export interface MarginRow {
  productId: number;
  name: string;
  categoryName: string | null;
  priceCents: number;
  /** Custo de referência, em centésimos de centavo. */
  refCost: number;
  marginBps: number | null;
  /** Custo zerado (cadastro rápido): a margem de 100% não é de verdade. */
  costMissing: boolean;
}

/** Margem cadastrada dos produtos ativos, da menor para a maior. */
export function marginReport(db: Database): MarginRow[] {
  const rows = db
    .prepare(
      'SELECT p.id, p.name, c.name AS category_name, p.price_cents, p.ref_cost FROM products p ' +
        'LEFT JOIN categories c ON c.id = p.category_id WHERE p.active = 1',
    )
    .all() as {
    id: number;
    name: string;
    category_name: string | null;
    price_cents: number;
    ref_cost: number;
  }[];
  return rows
    .map((row) => ({
      productId: row.id,
      name: row.name,
      categoryName: row.category_name,
      priceCents: row.price_cents,
      refCost: row.ref_cost,
      marginBps: marginBps(row.price_cents, row.ref_cost),
      costMissing: row.ref_cost === 0,
    }))
    .sort(
      (a, b) =>
        Number(a.costMissing) - Number(b.costMissing) ||
        (a.marginBps ?? 0) - (b.marginBps ?? 0) ||
        a.name.localeCompare(b.name, 'pt-BR'),
    );
}
