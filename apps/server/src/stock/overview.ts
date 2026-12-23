// O que as telas de estoque mostram: saldo por produto, alertas, lotes e histórico
// de movimentações. Tudo calculado da soma das movimentações.
import {
  expiryStatus,
  marginBps,
  storeDate,
  type AdjustmentReason,
  type ExpiryStatus,
  type MovementType,
} from '@pdv/domain';
import type { Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { buildProductFilter, type ProductQuery } from '../products/search.ts';
import { readSettings } from '../settings/settings.ts';

export const STOCK_ALERTS = ['expired', 'expiring', 'below_min', 'negative'] as const;
export type StockAlert = (typeof STOCK_ALERTS)[number];

export interface StockItem {
  productId: number;
  name: string;
  categoryName: string | null;
  priceCents: number;
  /** Custo em centésimos de centavo; zero é custo ainda não informado. */
  refCost: number;
  /** Lucro sobre o preço, pelo custo de hoje; `null` sem preço ou sem custo. */
  marginBps: number | null;
  active: boolean;
  tracksExpiry: boolean;
  minStockMilli: number;
  balanceMilli: number;
  /** Saldo sem lote: negativo de venda sem estoque, esperando regularização. */
  pendingMilli: number;
  expiredMilli: number;
  expiringMilli: number;
  /** Validade mais próxima entre os lotes com saldo. */
  nextExpiry: string | null;
  alerts: StockAlert[];
}

export interface StockPage {
  items: StockItem[];
  total: number;
}

interface ProductRow {
  id: number;
  name: string;
  category_name: string | null;
  price_cents: number;
  ref_cost: number;
  active: number;
  tracks_expiry: number;
  min_stock_milli: number;
  expiry_alert_days: number | null;
}

interface BalanceRow {
  product_id: number;
  lot_id: number | null;
  qty: number;
  expiry_date: string | null;
}

interface Totals {
  balance: number;
  pending: number;
  expired: number;
  expiring: number;
  nextExpiry: string | null;
}

/** Dias de alerta de validade por produto; `null` = o produto não controla validade. */
type AlertDays = Map<number, number | null>;

function alertDaysOf(rows: readonly ProductRow[], defaultDays: number): AlertDays {
  return new Map(
    rows.map((row) => [
      row.id,
      row.tracks_expiry === 1 ? (row.expiry_alert_days ?? defaultDays) : null,
    ]),
  );
}

/** Soma por produto e lote; `productIds` vazio = todos os produtos. */
function balancesFor(
  db: Database,
  productIds: number[] | null,
  alertDays: AlertDays,
  today: string,
): Map<number, Totals> {
  const filter =
    productIds === null ? '' : `WHERE product_id IN (${productIds.map(() => '?').join(', ')})`;
  const rows = db
    .prepare(
      'SELECT b.product_id, b.lot_id, b.qty, l.expiry_date FROM (' +
        `SELECT product_id, lot_id, SUM(qty_milli) AS qty FROM stock_movements ${filter} ` +
        'GROUP BY product_id, lot_id) b LEFT JOIN stock_lots l ON l.id = b.lot_id',
    )
    .all(...(productIds ?? [])) as unknown as BalanceRow[];
  const totals = new Map<number, Totals>();
  for (const row of rows) {
    const item = totals.get(row.product_id) ?? {
      balance: 0,
      pending: 0,
      expired: 0,
      expiring: 0,
      nextExpiry: null,
    };
    const days = alertDays.get(row.product_id) ?? null;
    item.balance += row.qty;
    if (row.lot_id === null) {
      item.pending += row.qty;
    } else if (row.qty > 0 && row.expiry_date !== null && days !== null) {
      const status = expiryStatus(row.expiry_date, today, days);
      if (status === 'expired') item.expired += row.qty;
      if (status === 'expiring') item.expiring += row.qty;
      if (item.nextExpiry === null || row.expiry_date < item.nextExpiry) {
        item.nextExpiry = row.expiry_date;
      }
    }
    totals.set(row.product_id, item);
  }
  return totals;
}

function toItem(row: ProductRow, totals: Totals | undefined): StockItem {
  const t = totals ?? { balance: 0, pending: 0, expired: 0, expiring: 0, nextExpiry: null };
  const alerts: StockAlert[] = [];
  if (t.expired > 0) alerts.push('expired');
  if (t.expiring > 0) alerts.push('expiring');
  if (row.active === 1 && row.min_stock_milli > 0 && t.balance < row.min_stock_milli) {
    alerts.push('below_min');
  }
  if (t.pending < 0) alerts.push('negative');
  return {
    productId: row.id,
    name: row.name,
    categoryName: row.category_name,
    priceCents: row.price_cents,
    refCost: row.ref_cost,
    marginBps: row.ref_cost === 0 ? null : marginBps(row.price_cents, row.ref_cost),
    active: row.active === 1,
    tracksExpiry: row.tracks_expiry === 1,
    minStockMilli: row.min_stock_milli,
    balanceMilli: t.balance,
    pendingMilli: t.pending,
    expiredMilli: t.expired,
    expiringMilli: t.expiring,
    nextExpiry: t.nextExpiry,
    alerts,
  };
}

export const STOCK_SORTS = ['name', 'margin'] as const;
export type StockSort = (typeof STOCK_SORTS)[number];

export interface StockQuery extends ProductQuery {
  alert?: StockAlert | undefined;
  /** `margin`: do menor lucro para o maior, com os sem custo no fim. */
  sort?: StockSort | undefined;
}

const SELECT_PRODUCT =
  'SELECT p.id, p.name, c.name AS category_name, p.price_cents, p.ref_cost, p.active, ' +
  'p.tracks_expiry, p.min_stock_milli, p.expiry_alert_days ' +
  'FROM products p LEFT JOIN categories c ON c.id = p.category_id';

/** Sem custo informado, o lucro não quer dizer nada: vai para o fim. */
function byMargin(a: StockItem, b: StockItem): number {
  if (a.marginBps === null || b.marginBps === null) {
    return Number(a.marginBps === null) - Number(b.marginBps === null);
  }
  return a.marginBps - b.marginBps;
}

/** O que vence antes primeiro. */
function byExpiry(a: StockItem, b: StockItem): number {
  return (a.nextExpiry ?? '9999').localeCompare(b.nextExpiry ?? '9999');
}

/**
 * Sem `status`, a tela Produtos mostra os ativos e os desativados que ainda têm saldo em algum
 * lote (ou negativo sem lote): são os que os alertas do Início contam e que pedem ação, como
 * baixar o vencido. Desativado sem nada no estoque não aparece.
 */
const ACTIVE_OR_STILL_IN_STOCK =
  '(p.active = 1 OR EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = p.id ' +
  'GROUP BY m.lot_id HAVING SUM(m.qty_milli) <> 0))';

/**
 * Lista da tela Produtos: por nome, ou pelo menor lucro (`sort`). Com `alert`, só os
 * produtos com aquele alerta; vencidos e vencendo, pela validade.
 */
export function stockList(db: Database, query: StockQuery, now: Date): StockPage {
  const today = storeDate(now);
  const defaultDays = readSettings(db).expiryAlertDays;
  const filter = buildProductFilter(db, { ...query, status: query.status ?? 'all' });
  const { params, codeProductId } = filter;
  const where =
    query.status !== undefined
      ? filter.where
      : filter.where === ''
        ? ` WHERE ${ACTIVE_OR_STILL_IN_STOCK}`
        : `${filter.where} AND ${ACTIVE_OR_STILL_IN_STOCK}`;
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const offset = Math.max(query.offset ?? 0, 0);
  const order = ' ORDER BY (p.id = ?) DESC, p.search_name, p.id';

  const { alert } = query;
  const sort = query.sort ?? 'name';
  if (alert === undefined && sort === 'name') {
    const total = Number(
      db.prepare(`SELECT COUNT(*) AS n FROM products p${where}`).get(...params)?.n,
    );
    const rows = db
      .prepare(`${SELECT_PRODUCT}${where}${order} LIMIT ? OFFSET ?`)
      .all(...params, codeProductId ?? 0, limit, offset) as unknown as ProductRow[];
    const totals = balancesFor(
      db,
      rows.map((row) => row.id),
      alertDaysOf(rows, defaultDays),
      today,
    );
    return { total, items: rows.map((row) => toItem(row, totals.get(row.id))) };
  }

  const rows = db
    .prepare(`${SELECT_PRODUCT}${where}${order}`)
    .all(...params, codeProductId ?? 0) as unknown as ProductRow[];
  const totals = balancesFor(db, null, alertDaysOf(rows, defaultDays), today);
  const matching = rows
    .map((row) => toItem(row, totals.get(row.id)))
    .filter((item) => alert === undefined || item.alerts.includes(alert));
  // A ordenação é estável: o empate continua por nome.
  if (sort === 'margin') matching.sort(byMargin);
  else if (alert === 'expired' || alert === 'expiring') matching.sort(byExpiry);
  return { total: matching.length, items: matching.slice(offset, offset + limit) };
}

export type AlertCounts = Record<StockAlert, number>;

/** Quantos produtos têm cada alerta (resumo do Início). Produtos ativos e desativados. */
export function stockAlertCounts(db: Database, now: Date): AlertCounts {
  const today = storeDate(now);
  const defaultDays = readSettings(db).expiryAlertDays;
  const rows = db.prepare(SELECT_PRODUCT).all() as unknown as ProductRow[];
  const totals = balancesFor(db, null, alertDaysOf(rows, defaultDays), today);
  const counts: AlertCounts = { expired: 0, expiring: 0, below_min: 0, negative: 0 };
  for (const row of rows) {
    for (const alert of toItem(row, totals.get(row.id)).alerts) counts[alert] += 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------------------
// Estoque de um produto

export interface LotView {
  lotId: number;
  expiryDate: string | null;
  status: ExpiryStatus | null;
  initialQtyMilli: number;
  qtyMilli: number;
  costCents: number;
  createdAt: string;
  entryId: number | null;
  adjustmentId: number | null;
  packCode: string | null;
}

export interface ProductStock {
  productId: number;
  balanceMilli: number;
  pendingMilli: number;
  pendingCostCents: number;
  minStockMilli: number;
  alertDays: number;
  /** Lotes com saldo, na ordem em que a venda vai tirar (FEFO), vencidos primeiro. */
  lots: LotView[];
}

export function productStock(db: Database, productId: number, now: Date): ProductStock {
  const product = db
    .prepare(
      'SELECT id, min_stock_milli, expiry_alert_days, tracks_expiry FROM products WHERE id = ?',
    )
    .get(productId) as
    | {
        id: number;
        min_stock_milli: number;
        expiry_alert_days: number | null;
        tracks_expiry: number;
      }
    | undefined;
  if (product === undefined) {
    throw new AppError('PRODUCT_NOT_FOUND', 'Produto não encontrado.', { status: 404 });
  }
  const today = storeDate(now);
  const alertDays = product.expiry_alert_days ?? readSettings(db).expiryAlertDays;
  const rows = db
    .prepare(
      'SELECT m.lot_id, SUM(m.qty_milli) AS qty, SUM(m.cost_cents) AS cost, l.expiry_date, ' +
        'l.initial_qty_milli, l.created_at, l.entry_id, l.adjustment_id, l.pack_code ' +
        'FROM stock_movements m LEFT JOIN stock_lots l ON l.id = m.lot_id ' +
        'WHERE m.product_id = ? GROUP BY m.lot_id',
    )
    .all(productId) as unknown as {
    lot_id: number | null;
    qty: number;
    cost: number;
    expiry_date: string | null;
    initial_qty_milli: number | null;
    created_at: string | null;
    entry_id: number | null;
    adjustment_id: number | null;
    pack_code: string | null;
  }[];
  let balance = 0;
  let pending = 0;
  let pendingCost = 0;
  const lots: LotView[] = [];
  for (const row of rows) {
    balance += row.qty;
    if (row.lot_id === null) {
      pending = row.qty;
      pendingCost = row.cost;
    } else if (row.qty > 0) {
      const expiryDate = product.tracks_expiry === 1 ? row.expiry_date : null;
      lots.push({
        lotId: row.lot_id,
        expiryDate,
        status: expiryDate === null ? null : expiryStatus(expiryDate, today, alertDays),
        initialQtyMilli: row.initial_qty_milli ?? 0,
        qtyMilli: row.qty,
        costCents: row.cost,
        createdAt: row.created_at ?? '',
        entryId: row.entry_id,
        adjustmentId: row.adjustment_id,
        packCode: row.pack_code,
      });
    }
  }
  const rank = (lot: LotView): number => (lot.status === 'expired' ? 0 : 1);
  lots.sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.expiryDate !== b.expiryDate) {
      if (a.expiryDate === null) return 1;
      if (b.expiryDate === null) return -1;
      return a.expiryDate < b.expiryDate ? -1 : 1;
    }
    return a.lotId - b.lotId;
  });
  return {
    productId,
    balanceMilli: balance,
    pendingMilli: pending,
    pendingCostCents: pendingCost,
    minStockMilli: product.min_stock_milli,
    alertDays,
    lots,
  };
}

export interface MovementView {
  id: number;
  type: MovementType;
  lotId: number | null;
  expiryDate: string | null;
  qtyMilli: number;
  costCents: number;
  entryId: number | null;
  adjustmentId: number | null;
  reason: AdjustmentReason | null;
  note: string | null;
  actor: string;
  at: string;
}

/** Histórico de movimentações de um produto, da mais nova para a mais antiga. */
export function productMovements(
  db: Database,
  productId: number,
  query: { beforeId?: number | undefined; limit?: number | undefined } = {},
): MovementView[] {
  const limit = query.limit ?? 50;
  const rows = db
    .prepare(
      'SELECT m.id, m.type, m.lot_id, l.expiry_date, m.qty_milli, m.cost_cents, m.entry_id, ' +
        'm.adjustment_id, a.reason, COALESCE(a.note, e.note) AS note, m.actor, m.at ' +
        'FROM stock_movements m LEFT JOIN stock_lots l ON l.id = m.lot_id ' +
        'LEFT JOIN stock_adjustments a ON a.id = m.adjustment_id ' +
        'LEFT JOIN stock_entries e ON e.id = m.entry_id ' +
        `WHERE m.product_id = ?${query.beforeId === undefined ? '' : ' AND m.id < ?'} ` +
        'ORDER BY m.id DESC LIMIT ?',
    )
    .all(
      productId,
      ...(query.beforeId === undefined ? [] : [query.beforeId]),
      limit,
    ) as unknown as {
    id: number;
    type: MovementType;
    lot_id: number | null;
    expiry_date: string | null;
    qty_milli: number;
    cost_cents: number;
    entry_id: number | null;
    adjustment_id: number | null;
    reason: AdjustmentReason | null;
    note: string | null;
    actor: string;
    at: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    lotId: row.lot_id,
    expiryDate: row.expiry_date,
    qtyMilli: row.qty_milli,
    costCents: row.cost_cents,
    entryId: row.entry_id,
    adjustmentId: row.adjustment_id,
    reason: row.reason,
    note: row.note,
    actor: row.actor,
    at: row.at,
  }));
}
