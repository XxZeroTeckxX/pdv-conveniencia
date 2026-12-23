// Venda. A finalização grava venda, itens,
// pagamentos e baixa de estoque numa transação só: ou tudo, ou nada. O identificador gerado
// no caixa torna o reenvio seguro: a venda já gravada volta sem gravar de novo, e o mesmo
// identificador com outro conteúdo é recusado.
import { createHash } from 'node:crypto';
import {
  allocateFefo,
  applyPromotions,
  checkCode,
  costAtReference,
  lineQtyMilli,
  lineTotalCents,
  MAX_LINE_PACKS,
  MAX_SALE_LINES,
  packPriceCents,
  paymentFeeCents,
  saleDescription,
  settlePayments,
  storeDate,
  sumCents,
  type Allocation,
  type LotBalance,
  type PaymentInput,
  type PaymentMethod,
  type PromotionResult,
  type ReturnKind,
  type ReturnReason,
  type StockPolicy,
} from '@pdv/domain';
import type { Actor } from '../audit/audit.ts';
import { requireOpenSession } from '../cash/sessions.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { buildProductFilter, matchesSearch } from '../products/search.ts';
import { activePromotions } from '../promotions/promotions.ts';
import { readSettings } from '../settings/settings.ts';
import { insertMovement, productLedger } from '../stock/ledger.ts';

export interface SaleLineInput {
  productId: number;
  /** O código lido; vazio = vendido pela busca, por unidade. */
  code: string | null;
  packs: number;
  /** O preço da embalagem que a tela mostrou: se mudou no servidor, a venda é recusada. */
  unitPriceCents: number;
}

export interface SaleInput {
  /** Gerado no caixa; o mesmo em todos os reenvios da mesma venda. */
  clientId: string;
  lines: SaleLineInput[];
  payments: PaymentInput[];
  /**
   * O total que a tela mostrou, já com os combos: se o servidor chegar a outro
   * (combo mudou ou saiu durante a venda), a venda é recusada com o total novo.
   */
  expectedTotalCents?: number | undefined;
}

/** Combo aplicado, como a tela e o comprovante mostram. */
export interface AppliedPromotionView {
  promotionId: number;
  name: string;
  times: number;
  discountCents: number;
}

/** Aviso de estoque de uma linha. */
export type StockWarning = 'no_stock' | 'expired_only';

export interface CheckedLine {
  index: number;
  productId: number;
  description: string;
  /** Preço atual da embalagem no servidor. */
  unitPriceCents: number;
  priceChanged: boolean;
  /** O que faltou no estoque, em milésimos (zero se há o bastante). */
  shortfallMilli: number;
  warning: StockWarning | null;
  /** Desconto dos combos nesta linha. */
  discountCents: number;
}

export interface SaleCheck {
  lines: CheckedLine[];
  grossCents: number;
  discountCents: number;
  /** Total com os combos. */
  totalCents: number;
  promotions: AppliedPromotionView[];
  stockPolicy: StockPolicy;
  /** Política "bloquear" com alguma linha sem estoque: a venda não fecha. */
  blocked: boolean;
  cashOpen: boolean;
}

export interface SaleItem {
  lineNo: number;
  productId: number;
  code: string | null;
  factorMilli: number;
  packs: number;
  qtyMilli: number;
  description: string;
  unitPriceCents: number;
  grossCents: number;
  discountCents: number;
  netCents: number;
  costCents: number;
  /** Já devolvido desta linha. */
  returnedQtyMilli: number;
  refundedCents: number;
  returnedCostCents: number;
}

export interface SalePayment {
  method: PaymentMethod;
  amountCents: number;
  tenderedCents: number;
  changeCents: number;
  feeBps: number;
  feeCents: number;
}

export interface Sale {
  id: number;
  clientId: string;
  cashSessionId: number;
  businessDate: string;
  status: 'completed' | 'cancelled';
  at: string;
  actor: string;
  grossCents: number;
  discountCents: number;
  totalCents: number;
  costCents: number;
  changeCents: number;
  items: SaleItem[];
  payments: SalePayment[];
  /** Combos aplicados. */
  promotions: AppliedPromotionView[];
  cancelledAt: string | null;
  cancelledBy: string | null;
  /** Soma do que já foi reembolsado (cancelamento e devoluções). */
  refundedCents: number;
  returns: SaleReturn[];
}

/** Um cancelamento ou devolução da venda. */
export interface SaleReturn {
  id: number;
  /** O pedido que a gravou: a tela sabe se a tentativa sem resposta entrou. */
  clientId: string | null;
  kind: ReturnKind;
  reason: ReturnReason;
  note: string | null;
  restock: boolean;
  cashSessionId: number;
  /** Data do caixa em que foi feita. */
  businessDate: string;
  refundCents: number;
  actor: string;
  at: string;
  refunds: { method: PaymentMethod; amountCents: number }[];
  items: { lineNo: number; qtyMilli: number; restockedQtyMilli: number; refundCents: number }[];
}

export interface SaleSummary {
  id: number;
  businessDate: string;
  at: string;
  actor: string;
  status: 'completed' | 'cancelled';
  totalCents: number;
  refundedCents: number;
  /** Quantos itens, como na tela de venda: 3 pães e 1 fardo são 4. */
  itemCount: number;
  methods: PaymentMethod[];
}

export interface FinalizeResult {
  sale: Sale;
  /** Linhas vendidas sem estoque lançado (política "permitir"). */
  warnings: { lineNo: number; description: string; warning: StockWarning }[];
  /** `true` quando a venda já estava gravada (reenvio). */
  replayed: boolean;
}

const CLIENT_ID = /^[A-Za-z0-9-]{8,64}$/;
const DESCRIPTION_MAX_LENGTH = 120;

// ---------------------------------------------------------------------------------------
// Planejar: preços atuais, embalagens e baixa FEFO, sem gravar nada

interface PlannedLine {
  index: number;
  input: SaleLineInput;
  productId: number;
  refCost: number;
  code: string | null;
  factorMilli: number;
  description: string;
  unitPriceCents: number;
  qtyMilli: number;
  allocations: Allocation[];
  shortfallMilli: number;
  warning: StockWarning | null;
  /** Entra em combo: só o que não é fardo com preço próprio. */
  eligible: boolean;
  /** Preço de uma unidade do produto (o combo conta por unidade). */
  productUnitPriceCents: number;
}

interface ProductRow {
  id: number;
  name: string;
  active: number;
  price_cents: number;
  ref_cost: number;
}

function lineError(index: number, code: string, message: string): AppError {
  return new AppError(code, `Linha ${String(index + 1)}: ${message}`, {
    details: { line: index },
  });
}

/** Faltou estoque: não há, ou o que há no sistema está vencido? */
function shortfallWarning(lots: readonly LotBalance[], today: string): StockWarning {
  const expiredLeft = lots.some(
    (lot) => lot.qtyMilli > 0 && lot.expiryDate !== null && lot.expiryDate < today,
  );
  return expiredLeft ? 'expired_only' : 'no_stock';
}

function planLines(db: Database, lines: readonly SaleLineInput[], today: string): PlannedLine[] {
  if (lines.length === 0) throw new AppError('SALE_EMPTY', 'A venda não tem itens.');
  if (lines.length > MAX_SALE_LINES) {
    throw new AppError('SALE_TOO_MANY_LINES', `A venda passa de ${String(MAX_SALE_LINES)} linhas.`);
  }
  const products = new Map<number, ProductRow>();
  // O que resta de cada lote, descontado linha a linha (duas linhas do mesmo produto).
  const lotsByProduct = new Map<number, LotBalance[]>();
  return lines.map((input, index) => {
    if (!Number.isSafeInteger(input.packs) || input.packs < 1 || input.packs > MAX_LINE_PACKS) {
      throw lineError(index, 'SALE_LINE_INVALID', 'quantidade inválida.');
    }
    let product = products.get(input.productId);
    if (product === undefined) {
      product = db
        .prepare('SELECT id, name, active, price_cents, ref_cost FROM products WHERE id = ?')
        .get(input.productId) as ProductRow | undefined;
      if (product === undefined) {
        throw lineError(index, 'PRODUCT_NOT_FOUND', 'produto não encontrado.');
      }
      products.set(product.id, product);
    }
    if (product.active !== 1) {
      throw lineError(index, 'PRODUCT_INACTIVE', `${product.name} está fora de linha.`);
    }

    let code: string | null = null;
    let factorMilli = 1000;
    let label: string | null = null;
    let ownPrice: number | null = null;
    if (input.code !== null) {
      const checked = checkCode(input.code);
      const row = checked.ok
        ? (db
            .prepare(
              'SELECT factor_milli, label, own_price_cents FROM product_codes WHERE code = ? AND product_id = ?',
            )
            .get(checked.code, product.id) as
            | { factor_milli: number; label: string | null; own_price_cents: number | null }
            | undefined)
        : undefined;
      if (!checked.ok || row === undefined) {
        throw lineError(
          index,
          'SALE_CODE_INVALID',
          `o código ${input.code} não é mais de ${product.name}.`,
        );
      }
      code = checked.code;
      factorMilli = row.factor_milli;
      label = row.label;
      ownPrice = row.own_price_cents;
    }
    const unitPriceCents = packPriceCents(product.price_cents, factorMilli, ownPrice);
    const qtyMilli = lineQtyMilli({ factorMilli, packs: input.packs });

    let lots = lotsByProduct.get(product.id);
    if (lots === undefined) {
      lots = productLedger(db, product.id).lots.map((lot) => ({ ...lot }));
      lotsByProduct.set(product.id, lots);
    }
    const { allocations, shortfallMilli } = allocateFefo(lots, qtyMilli, today, 'sale');
    for (const allocation of allocations) {
      const lot = lots.find((item) => item.lotId === allocation.lotId);
      if (lot !== undefined) {
        lot.qtyMilli -= allocation.qtyMilli;
        lot.costCents -= allocation.costCents;
      }
    }
    return {
      index,
      input,
      productId: product.id,
      refCost: product.ref_cost,
      code,
      factorMilli,
      description: saleDescription(product.name, label, factorMilli).slice(
        0,
        DESCRIPTION_MAX_LENGTH,
      ),
      unitPriceCents,
      qtyMilli,
      allocations,
      shortfallMilli,
      warning: shortfallMilli === 0 ? null : shortfallWarning(lots, today),
      eligible: ownPrice === null,
      productUnitPriceCents: product.price_cents,
    };
  });
}

/** Combos ativos aplicados às linhas (o mesmo motor da tela). */
function promotionsFor(db: Database, planned: readonly PlannedLine[]): PromotionResult {
  return applyPromotions(
    planned.map((line) => ({
      productId: line.productId,
      qtyMilli: line.qtyMilli,
      unitPriceCents: line.productUnitPriceCents,
      eligible: line.eligible,
    })),
    activePromotions(db),
  );
}

function promotionViews(result: PromotionResult): AppliedPromotionView[] {
  return result.applications.map((item) => ({
    promotionId: item.promotionId,
    name: item.name,
    times: item.times,
    discountCents: item.discountCents,
  }));
}

function hasOpenCash(db: Database): boolean {
  return db.prepare("SELECT 1 FROM cash_sessions WHERE status = 'open'").get() !== undefined;
}

/** Confere o carrinho sem gravar: preços atuais e avisos de estoque, para a tela. */
export function checkSale(db: Database, lines: readonly SaleLineInput[], now: Date): SaleCheck {
  const planned = planLines(db, lines, storeDate(now));
  const stockPolicy = readSettings(db).stockPolicy;
  const promotions = promotionsFor(db, planned);
  const gross = sumCents(
    planned.map((line) =>
      lineTotalCents({ unitPriceCents: line.unitPriceCents, packs: line.input.packs }),
    ),
  );
  return {
    lines: planned.map((line) => ({
      index: line.index,
      productId: line.productId,
      description: line.description,
      unitPriceCents: line.unitPriceCents,
      priceChanged: line.unitPriceCents !== line.input.unitPriceCents,
      shortfallMilli: line.shortfallMilli,
      warning: line.warning,
      discountCents: promotions.lineDiscounts[line.index] ?? 0,
    })),
    grossCents: gross,
    discountCents: promotions.discountCents,
    totalCents: gross - promotions.discountCents,
    promotions: promotionViews(promotions),
    stockPolicy,
    blocked: stockPolicy === 'block' && planned.some((line) => line.shortfallMilli > 0),
    cashOpen: hasOpenCash(db),
  };
}

// ---------------------------------------------------------------------------------------
// Ler

interface SaleRow {
  id: number;
  client_id: string;
  request_hash: string;
  cash_session_id: number;
  business_date: string;
  status: 'completed' | 'cancelled';
  at: string;
  actor: string;
  gross_cents: number;
  discount_cents: number;
  total_cents: number;
  cost_cents: number;
  change_cents: number;
  cancelled_at: string | null;
  cancelled_by: string | null;
}

const SALE_COLUMNS =
  'id, client_id, request_hash, cash_session_id, business_date, status, at, actor, ' +
  'gross_cents, discount_cents, total_cents, cost_cents, change_cents, cancelled_at, cancelled_by';

function saleReturns(db: Database, saleId: number): SaleReturn[] {
  const rows = db
    .prepare(
      'SELECT r.id, r.client_id, r.kind, r.reason, r.note, r.restock, r.cash_session_id, ' +
        'cs.business_date, r.refund_cents, r.actor, r.at FROM returns r ' +
        'JOIN cash_sessions cs ON cs.id = r.cash_session_id WHERE r.sale_id = ? ORDER BY r.id',
    )
    .all(saleId) as {
    id: number;
    client_id: string | null;
    kind: ReturnKind;
    reason: ReturnReason;
    note: string | null;
    restock: number;
    cash_session_id: number;
    business_date: string;
    refund_cents: number;
    actor: string;
    at: string;
  }[];
  const refunds = db.prepare(
    'SELECT method, amount_cents FROM return_refunds WHERE return_id = ? ORDER BY id',
  );
  const items = db.prepare(
    'SELECT i.line_no, r.qty_milli, r.restocked_qty_milli, r.refund_cents FROM return_items r ' +
      'JOIN sale_items i ON i.id = r.sale_item_id WHERE r.return_id = ? ORDER BY i.line_no',
  );
  return rows.map((row) => ({
    id: row.id,
    clientId: row.client_id,
    kind: row.kind,
    reason: row.reason,
    note: row.note,
    restock: row.restock === 1,
    cashSessionId: row.cash_session_id,
    businessDate: row.business_date,
    refundCents: row.refund_cents,
    actor: row.actor,
    at: row.at,
    refunds: (refunds.all(row.id) as { method: PaymentMethod; amount_cents: number }[]).map(
      (refund) => ({ method: refund.method, amountCents: refund.amount_cents }),
    ),
    items: (
      items.all(row.id) as {
        line_no: number;
        qty_milli: number;
        restocked_qty_milli: number;
        refund_cents: number;
      }[]
    ).map((item) => ({
      lineNo: item.line_no,
      qtyMilli: item.qty_milli,
      restockedQtyMilli: item.restocked_qty_milli,
      refundCents: item.refund_cents,
    })),
  }));
}

function toSale(db: Database, row: SaleRow): Sale {
  const items = db
    .prepare(
      'SELECT i.line_no, i.product_id, i.code, i.factor_milli, i.packs, i.qty_milli, ' +
        'i.description, i.unit_price_cents, i.gross_cents, i.discount_cents, i.net_cents, ' +
        'i.cost_cents, coalesce(sum(r.qty_milli), 0) AS returned_qty, ' +
        'coalesce(sum(r.refund_cents), 0) AS refunded, coalesce(sum(r.cost_cents), 0) AS returned_cost ' +
        'FROM sale_items i LEFT JOIN return_items r ON r.sale_item_id = i.id ' +
        'WHERE i.sale_id = ? GROUP BY i.id ORDER BY i.line_no',
    )
    .all(row.id) as {
    line_no: number;
    product_id: number;
    code: string | null;
    factor_milli: number;
    packs: number;
    qty_milli: number;
    description: string;
    unit_price_cents: number;
    gross_cents: number;
    discount_cents: number;
    net_cents: number;
    cost_cents: number;
    returned_qty: number;
    refunded: number;
    returned_cost: number;
  }[];
  const payments = db
    .prepare(
      'SELECT method, amount_cents, tendered_cents, change_cents, fee_bps, fee_cents ' +
        'FROM sale_payments WHERE sale_id = ? ORDER BY id',
    )
    .all(row.id) as {
    method: PaymentMethod;
    amount_cents: number;
    tendered_cents: number;
    change_cents: number;
    fee_bps: number;
    fee_cents: number;
  }[];
  return {
    id: row.id,
    clientId: row.client_id,
    cashSessionId: row.cash_session_id,
    businessDate: row.business_date,
    status: row.status,
    at: row.at,
    actor: row.actor,
    grossCents: row.gross_cents,
    discountCents: row.discount_cents,
    totalCents: row.total_cents,
    costCents: row.cost_cents,
    changeCents: row.change_cents,
    items: items.map((item) => ({
      lineNo: item.line_no,
      productId: item.product_id,
      code: item.code,
      factorMilli: item.factor_milli,
      packs: item.packs,
      qtyMilli: item.qty_milli,
      description: item.description,
      unitPriceCents: item.unit_price_cents,
      grossCents: item.gross_cents,
      discountCents: item.discount_cents,
      netCents: item.net_cents,
      costCents: item.cost_cents,
      returnedQtyMilli: item.returned_qty,
      refundedCents: item.refunded,
      returnedCostCents: item.returned_cost,
    })),
    payments: payments.map((payment) => ({
      method: payment.method,
      amountCents: payment.amount_cents,
      tenderedCents: payment.tendered_cents,
      changeCents: payment.change_cents,
      feeBps: payment.fee_bps,
      feeCents: payment.fee_cents,
    })),
    promotions: (
      db
        .prepare(
          'SELECT promotion_id, name, times, discount_cents FROM sale_promotions WHERE sale_id = ? ORDER BY id',
        )
        .all(row.id) as {
        promotion_id: number;
        name: string;
        times: number;
        discount_cents: number;
      }[]
    ).map((item) => ({
      promotionId: item.promotion_id,
      name: item.name,
      times: item.times,
      discountCents: item.discount_cents,
    })),
    cancelledAt: row.cancelled_at,
    cancelledBy: row.cancelled_by,
    refundedCents: sumCents(items.map((item) => item.refunded)),
    returns: saleReturns(db, row.id),
  };
}

export function getSale(db: Database, id: number): Sale | null {
  const row = db.prepare(`SELECT ${SALE_COLUMNS} FROM sales WHERE id = ?`).get(id) as
    SaleRow | undefined;
  return row === undefined ? null : toSale(db, row);
}

export interface SaleListQuery {
  cashSessionId?: number | undefined;
  /** Data do caixa ("AAAA-MM-DD"). */
  businessDate?: string | undefined;
  /** Produto vendido: nome (palavras em qualquer ordem) ou código. */
  product?: string | undefined;
  beforeId?: number | undefined;
  limit: number;
}

/**
 * Nomes com que algum produto foi vendido, diferentes do nome de agora, e que servem para a
 * busca: o produto mudou de nome depois (o do cadastro rápido, arrumado mais tarde), e a venda
 * não era achada pelo nome que está escrito nela. Traz também os fardos.
 */
function soldNames(db: Database, query: string): string[] {
  const rows = db
    .prepare(
      'SELECT DISTINCT i.description FROM sale_items i JOIN products p ON p.id = i.product_id ' +
        'WHERE i.description <> p.name',
    )
    .all() as { description: string }[];
  return rows.map((row) => row.description).filter((name) => matchesSearch(name, query));
}

/**
 * Do mais novo para o mais antigo. Filtros: caixa, data do caixa e produto vendido (a
 * pessoa acha a venda sem comprovante impresso).
 */
export function listSales(db: Database, query: SaleListQuery): SaleSummary[] {
  const where = ['s.id < ?'];
  const params: (string | number)[] = [query.beforeId ?? Number.MAX_SAFE_INTEGER];
  if (query.cashSessionId !== undefined) {
    where.push('s.cash_session_id = ?');
    params.push(query.cashSessionId);
  }
  if (query.businessDate !== undefined) {
    where.push('s.business_date = ?');
    params.push(query.businessDate);
  }
  const product = query.product?.trim() ?? '';
  if (product !== '') {
    const filter = buildProductFilter(db, { q: product, status: 'all' });
    where.push(
      `(s.id IN (SELECT i.sale_id FROM sale_items i JOIN products p ON p.id = i.product_id${filter.where}) ` +
        'OR s.id IN (SELECT i.sale_id FROM sale_items i ' +
        'WHERE i.description IN (SELECT value FROM json_each(?))))',
    );
    params.push(...filter.params, JSON.stringify(soldNames(db, product)));
  }
  const rows = db
    .prepare(
      'SELECT s.id, s.business_date, s.at, s.actor, s.status, s.total_cents, ' +
        '(SELECT sum(i.packs) FROM sale_items i WHERE i.sale_id = s.id) AS item_count, ' +
        '(SELECT coalesce(sum(r.refund_cents), 0) FROM returns r WHERE r.sale_id = s.id) AS refunded, ' +
        '(SELECT group_concat(DISTINCT p.method) FROM sale_payments p WHERE p.sale_id = s.id) AS methods ' +
        `FROM sales s WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT ?`,
    )
    .all(...params, query.limit) as {
    id: number;
    business_date: string;
    at: string;
    actor: string;
    status: 'completed' | 'cancelled';
    total_cents: number;
    item_count: number;
    refunded: number;
    methods: string | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    businessDate: row.business_date,
    at: row.at,
    actor: row.actor,
    status: row.status,
    totalCents: row.total_cents,
    refundedCents: row.refunded,
    itemCount: row.item_count,
    methods: (row.methods ?? '').split(',').filter((m) => m !== '') as PaymentMethod[],
  }));
}

// ---------------------------------------------------------------------------------------
// Finalizar

/** SHA-256 do pedido, na forma canônica (a ordem dos campos não muda o resultado). */
export function saleRequestHash(input: SaleInput): string {
  // O total esperado só entra quando vem: a venda pendente de antes da
  // atualização continua com a mesma impressão digital.
  const canonical = JSON.stringify({
    lines: input.lines.map((line) => [line.productId, line.code, line.packs, line.unitPriceCents]),
    payments: input.payments.map((payment) => [payment.method, payment.amountCents]),
    ...(input.expectedTotalCents === undefined ? {} : { total: input.expectedTotalCents }),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function findByClientId(db: Database, clientId: string): SaleRow | undefined {
  return db.prepare(`SELECT ${SALE_COLUMNS} FROM sales WHERE client_id = ?`).get(clientId) as
    SaleRow | undefined;
}

/**
 * O que já foi vendido sem estoque numa venda gravada. A resposta que se perdeu levava o aviso
 * junto, e o reenvio chegava sem ele.
 */
function recordedWarnings(db: Database, saleId: number, today: string): FinalizeResult['warnings'] {
  const rows = db
    .prepare(
      'SELECT i.line_no, i.description, i.product_id FROM sale_items i WHERE i.sale_id = ? ' +
        'AND EXISTS (SELECT 1 FROM stock_movements m WHERE m.sale_item_id = i.id ' +
        "AND m.type = 'sale' AND m.lot_id IS NULL) ORDER BY i.line_no",
    )
    .all(saleId) as { line_no: number; description: string; product_id: number }[];
  return rows.map((row) => ({
    lineNo: row.line_no,
    description: row.description,
    warning: shortfallWarning(productLedger(db, row.product_id).lots, today),
  }));
}

export function finalizeSale(
  db: Database,
  input: SaleInput,
  actor: Actor,
  now: Date,
): FinalizeResult {
  if (!CLIENT_ID.test(input.clientId)) {
    throw new AppError('SALE_CLIENT_ID_INVALID', 'Identificador da venda inválido.');
  }
  const hash = saleRequestHash(input);
  return inTransaction(db, () => {
    // Reenvio: a venda já gravada volta como estava.
    const existing = findByClientId(db, input.clientId);
    if (existing !== undefined) {
      if (existing.request_hash !== hash) {
        // O que já entrou, para a tela tirar só isso: o resto ainda não foi cobrado.
        const lines = toSale(db, existing).items.map(({ productId, code, packs }) => ({
          productId,
          code,
          packs,
        }));
        throw new AppError(
          'SALE_ID_REUSED',
          'Esta venda já foi gravada com outro conteúdo. Confira as últimas vendas.',
          { status: 409, details: { saleId: existing.id, lines } },
        );
      }
      return {
        sale: toSale(db, existing),
        warnings: recordedWarnings(db, existing.id, storeDate(now)),
        replayed: true,
      };
    }

    const session = requireOpenSession(db);
    const settings = readSettings(db);
    const planned = planLines(db, input.lines, storeDate(now));

    const changed = planned.filter((line) => line.unitPriceCents !== line.input.unitPriceCents);
    if (changed.length > 0) {
      throw new AppError('SALE_PRICE_CHANGED', 'O preço mudou. Confira o novo total.', {
        status: 409,
        details: {
          lines: changed.map((line) => ({
            index: line.index,
            productId: line.productId,
            description: line.description,
            oldPriceCents: line.input.unitPriceCents,
            newPriceCents: line.unitPriceCents,
          })),
        },
      });
    }
    const short = planned.filter((line) => line.shortfallMilli > 0);
    if (settings.stockPolicy === 'block' && short.length > 0) {
      throw new AppError(
        'SALE_STOCK_INSUFFICIENT',
        'Sem estoque para: ' + short.map((line) => line.description).join(', ') + '.',
        {
          status: 409,
          details: {
            lines: short.map((line) => ({
              index: line.index,
              description: line.description,
              shortfallMilli: line.shortfallMilli,
              warning: line.warning,
            })),
          },
        },
      );
    }

    const gross = sumCents(
      planned.map((line) =>
        lineTotalCents({ unitPriceCents: line.unitPriceCents, packs: line.input.packs }),
      ),
    );
    const promotions = promotionsFor(db, planned);
    const total = gross - promotions.discountCents;
    if (input.expectedTotalCents !== undefined && input.expectedTotalCents !== total) {
      throw new AppError('SALE_TOTAL_CHANGED', 'Os combos mudaram. Confira o novo total.', {
        status: 409,
        details: {
          totalCents: total,
          discountCents: promotions.discountCents,
          promotions: promotionViews(promotions),
        },
      });
    }
    const settlement = settlePayments(total, input.payments);
    if (!settlement.ok) throw new AppError(settlement.code, settlement.message);

    const lineCosts = planned.map((line) =>
      sumCents([
        ...line.allocations.map((allocation) => allocation.costCents),
        line.shortfallMilli > 0 ? costAtReference(line.refCost, line.shortfallMilli) : 0,
      ]),
    );
    const at = now.toISOString();
    const saleId = Number(
      db
        .prepare(
          'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, ' +
            'gross_cents, discount_cents, total_cents, cost_cents, change_cents, user_id, actor, at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          input.clientId,
          hash,
          session.id,
          session.businessDate,
          gross,
          promotions.discountCents,
          total,
          sumCents(lineCosts),
          settlement.changeCents,
          actor.userId,
          actor.name,
          at,
        ).lastInsertRowid,
    );

    const insertItem = db.prepare(
      'INSERT INTO sale_items (sale_id, line_no, product_id, code, factor_milli, packs, ' +
        'qty_milli, description, unit_price_cents, gross_cents, discount_cents, net_cents, ' +
        'cost_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const itemIds: number[] = [];
    planned.forEach((line, position) => {
      const lineGross = lineTotalCents({
        unitPriceCents: line.unitPriceCents,
        packs: line.input.packs,
      });
      const lineDiscount = promotions.lineDiscounts[position] ?? 0;
      const itemId = Number(
        insertItem.run(
          saleId,
          position + 1,
          line.productId,
          line.code,
          line.factorMilli,
          line.input.packs,
          line.qtyMilli,
          line.description,
          line.unitPriceCents,
          lineGross,
          lineDiscount,
          lineGross - lineDiscount,
          lineCosts[position] ?? 0,
        ).lastInsertRowid,
      );
      itemIds.push(itemId);
      for (const allocation of line.allocations) {
        insertMovement(
          db,
          {
            productId: line.productId,
            lotId: allocation.lotId,
            type: 'sale',
            qtyMilli: -allocation.qtyMilli,
            costCents: -allocation.costCents,
            saleItemId: itemId,
          },
          actor,
          at,
        );
      }
      if (line.shortfallMilli > 0) {
        // Sem estoque lançado: saldo sem lote, com o custo de referência.
        insertMovement(
          db,
          {
            productId: line.productId,
            lotId: null,
            type: 'sale',
            qtyMilli: -line.shortfallMilli,
            costCents: -costAtReference(line.refCost, line.shortfallMilli),
            saleItemId: itemId,
          },
          actor,
          at,
        );
      }
    });

    // Combos aplicados e o desconto de cada item (rateio pelo preço cheio).
    const insertPromotion = db.prepare(
      'INSERT INTO sale_promotions (sale_id, promotion_id, name, times, discount_cents) VALUES (?, ?, ?, ?, ?)',
    );
    const insertPromotionItem = db.prepare(
      'INSERT INTO sale_promotion_items (sale_promotion_id, sale_item_id, qty_milli, discount_cents) VALUES (?, ?, ?, ?)',
    );
    for (const application of promotions.applications) {
      const appliedId = Number(
        insertPromotion.run(
          saleId,
          application.promotionId,
          application.name,
          application.times,
          application.discountCents,
        ).lastInsertRowid,
      );
      for (const slice of application.slices) {
        insertPromotionItem.run(
          appliedId,
          itemIds[slice.lineIndex] ?? 0,
          slice.qtyMilli,
          slice.discountCents,
        );
      }
    }

    const insertPayment = db.prepare(
      'INSERT INTO sale_payments (sale_id, method, amount_cents, tendered_cents, change_cents, ' +
        'fee_bps, fee_cents) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const payment of settlement.payments) {
      const feeBps = settings.paymentFeesBps[payment.method];
      insertPayment.run(
        saleId,
        payment.method,
        payment.amountCents,
        payment.tenderedCents,
        payment.changeCents,
        feeBps,
        paymentFeeCents(payment.amountCents, feeBps),
      );
    }

    const row = findByClientId(db, input.clientId);
    if (row === undefined) throw new Error('Venda recém-gravada não encontrada');
    return {
      sale: toSale(db, row),
      warnings: planned
        .filter((line) => line.warning !== null)
        .map((line) => ({
          lineNo: line.index + 1,
          description: line.description,
          warning: line.warning ?? 'no_stock',
        })),
      replayed: false,
    };
  });
}
