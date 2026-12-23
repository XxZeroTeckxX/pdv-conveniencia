// Ajustes de estoque: motivo obrigatório; perda, quebra e
// vencimento tiram da validade escolhida ou, no automático, primeiro do vencido e depois pelo
// FEFO. A contagem (inventário) deixa o estoque igual ao contado; a primeira diz o que a loja
// já tinha, e não é lucro.
import {
  ADJUSTMENT_REASONS,
  allocateFefo,
  costAtReference,
  countSurplus,
  formatQuantity,
  MAX_STOCK_QTY_MILLI,
  MILLI_PER_UNIT,
  proportionalCost,
  STOCK_NOTE_MAX_LENGTH,
  storeDate,
  type AdjustmentReason,
  type Allocation,
} from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { requestClientId, requestFingerprint, reusedRequest } from '../request-ids.ts';
import { insertMovement, productLedger, type ProductLedger } from './ledger.ts';

export type RemovalReason = Exclude<AdjustmentReason, 'inventory'>;

export interface RemovalInput {
  /** Gerado na tela, o mesmo no reenvio. Vazio nos pedidos de antes. */
  clientId?: string | null | undefined;
  productId: number;
  reason: string;
  qtyMilli: number;
  /** De qual validade sai (`null` = o que não tem). Ausente: vencido primeiro, depois FEFO. */
  expiryDate?: string | null | undefined;
  note: string | null;
}

export interface CountInput {
  /** Gerado na tela, o mesmo no reenvio. */
  clientId?: string | null | undefined;
  productId: number;
  countedQtyMilli: number;
  /** O saldo que a tela mostrou: se mudou no meio da contagem, ela é recusada. */
  expectedBalanceMilli?: number | undefined;
  /** Validade das unidades a mais, quando o produto controla validade. */
  expiryDate: string | null;
  note: string | null;
}

export interface AdjustmentResult {
  adjustmentId: number;
  productId: number;
  reason: AdjustmentReason;
  /** Quanto o estoque mudou (negativo = saiu). */
  changeMilli: number;
  balanceMilli: number;
  /** A contagem do estoque que a loja já tinha: nem lucro nem perda. */
  opening: boolean;
}

/** O que foi o acerto, quando ele não é sobra nem perda (migração 0013). */
type AdjustmentKind = 'opening' | 'cost' | 'return';

function invalid(code: string, message: string): AppError {
  return new AppError(code, message);
}

function units(qtyMilli: number): string {
  return formatQuantity(qtyMilli);
}

function validateNote(note: string | null): string | null {
  if (note === null) return null;
  const trimmed = note.trim().replace(/\s+/g, ' ');
  if (trimmed === '') return null;
  if (trimmed.length > STOCK_NOTE_MAX_LENGTH) {
    throw invalid(
      'NOTE_TOO_LONG',
      `A observação tem no máximo ${String(STOCK_NOTE_MAX_LENGTH)} caracteres.`,
    );
  }
  return trimmed;
}

function requireWholeUnits(qtyMilli: number, allowZero: boolean): void {
  const min = allowZero ? 0 : MILLI_PER_UNIT;
  if (
    !Number.isSafeInteger(qtyMilli) ||
    qtyMilli < min ||
    qtyMilli > MAX_STOCK_QTY_MILLI ||
    qtyMilli % MILLI_PER_UNIT !== 0
  ) {
    throw invalid(
      'ADJUSTMENT_QTY_INVALID',
      `Digite uma quantidade inteira de unidades (até ${units(MAX_STOCK_QTY_MILLI)}).`,
    );
  }
}

function loadProduct(
  db: Database,
  id: number,
): { id: number; name: string; tracksExpiry: boolean; refCost: number } {
  const row = db
    .prepare('SELECT id, name, tracks_expiry, ref_cost FROM products WHERE id = ?')
    .get(id) as { id: number; name: string; tracks_expiry: number; ref_cost: number } | undefined;
  if (row === undefined) {
    throw new AppError('PRODUCT_NOT_FOUND', 'Produto não encontrado.', { status: 404 });
  }
  return {
    id: row.id,
    name: row.name,
    tracksExpiry: row.tracks_expiry === 1,
    refCost: row.ref_cost,
  };
}

function insertAdjustment(
  db: Database,
  values: {
    productId: number;
    reason: AdjustmentReason;
    note: string | null;
    countedQtyMilli: number | null;
    previousQtyMilli: number;
    /** Identificador do pedido e impressão digital. */
    clientId?: string | null;
    requestHash?: string | null;
    kind?: AdjustmentKind | null;
  },
  actor: Actor,
  at: string,
): number {
  return Number(
    db
      .prepare(
        'INSERT INTO stock_adjustments (product_id, reason, note, counted_qty_milli, previous_qty_milli, ' +
          'user_id, actor, at, client_id, request_hash, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        values.productId,
        values.reason,
        values.note,
        values.countedQtyMilli,
        values.previousQtyMilli,
        actor.userId,
        actor.name,
        at,
        values.clientId ?? null,
        values.requestHash ?? null,
        values.kind ?? null,
      ).lastInsertRowid,
  );
}

/** Lote que nasce de um acerto: a sobra da contagem, ou a devolução sem lote para onde voltar. */
function insertLot(
  db: Database,
  values: {
    productId: number;
    adjustmentId: number;
    expiryDate: string | null;
    qtyMilli: number;
    costCents: number;
  },
  at: string,
): number {
  return Number(
    db
      .prepare(
        'INSERT INTO stock_lots (product_id, adjustment_id, expiry_date, initial_qty_milli, ' +
          'total_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        values.productId,
        values.adjustmentId,
        values.expiryDate,
        values.qtyMilli,
        values.costCents,
        at,
      ).lastInsertRowid,
  );
}

/**
 * Lote do que volta de uma venda sem ter para onde voltar: saiu sem estar no estoque, e
 * uma contagem já tinha zerado o que faltava. Quem grava a movimentação é a devolução.
 */
export function createReturnedLot(
  db: Database,
  productId: number,
  saleId: number,
  back: { qtyMilli: number; costCents: number },
  actor: Actor,
  at: string,
): number {
  const previousQtyMilli = productLedger(db, productId).totalQtyMilli;
  const adjustmentId = insertAdjustment(
    db,
    {
      productId,
      reason: 'inventory',
      note: `Devolução da venda nº ${String(saleId)}`,
      countedQtyMilli: previousQtyMilli + back.qtyMilli,
      previousQtyMilli,
      kind: 'return',
    },
    actor,
    at,
  );
  return insertLot(db, { productId, adjustmentId, expiryDate: null, ...back }, at);
}

/** Por quanto tempo corrigir a primeira contagem ainda é acertar o estoque inicial. */
const OPENING_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A contagem é do estoque que a loja já tinha? É a primeira que acha mais do que o
 * sistema sabia, ou a de um produto que nunca teve entrada; e, por 30 dias, as que corrigem essa.
 * Daí em diante, sobra é ganho e falta é perda. Sem isso, cadastrar o estoque de uma loja que já
 * funciona dava o estoque inteiro como lucro.
 */
function isOpeningCount(db: Database, productId: number, surplus: number, now: Date): boolean {
  const counts = db
    .prepare(
      "SELECT kind, at FROM stock_adjustments WHERE product_id = ? AND reason = 'inventory' " +
        "AND (kind IS NULL OR kind = 'opening') ORDER BY id",
    )
    .all(productId) as { kind: 'opening' | null; at: string }[];
  const opening = counts.find((count) => count.kind === 'opening');
  if (opening !== undefined) return now.getTime() - Date.parse(opening.at) < OPENING_MS;
  if (surplus <= 0) return false;
  if (counts.length === 0) return true;
  const received = db
    .prepare(
      'SELECT 1 FROM stock_lots l JOIN stock_entries e ON e.id = l.entry_id ' +
        'WHERE l.product_id = ? AND e.reversed_at IS NULL LIMIT 1',
    )
    .get(productId);
  return received === undefined;
}

/**
 * O custo só foi dito depois da contagem: o que ainda resta do que entrou contado, sem custo,
 * passa a valer o custo de agora. A pessoa conta na loja, e o custo está na nota; sem
 * isso, vender essas unidades era lucro inteiro, para sempre. O que veio de graça numa
 * entrada continua de graça.
 */
export function giveCostToCounted(
  db: Database,
  productId: number,
  refCost: number,
  actor: Actor,
  at: string,
): void {
  const lots = db
    .prepare(
      'SELECT l.id, sum(m.qty_milli) AS qty FROM stock_lots l ' +
        'JOIN stock_movements m ON m.lot_id = l.id ' +
        'WHERE l.product_id = ? AND l.adjustment_id IS NOT NULL GROUP BY l.id ' +
        'HAVING sum(m.qty_milli) > 0 AND sum(m.cost_cents) = 0 ORDER BY l.id',
    )
    .all(productId) as { id: number; qty: number }[];
  if (lots.length === 0) return;
  const total = lots.reduce((sum, lot) => sum + lot.qty, 0);
  const adjustmentId = insertAdjustment(
    db,
    {
      productId,
      reason: 'inventory',
      note: null,
      countedQtyMilli: total,
      previousQtyMilli: total,
      kind: 'cost',
    },
    actor,
    at,
  );
  for (const lot of lots) {
    const move = (qtyMilli: number, costCents: number): void => {
      insertMovement(
        db,
        { productId, lotId: lot.id, type: 'adjustment', qtyMilli, costCents, adjustmentId },
        actor,
        at,
      );
    };
    move(-lot.qty, 0);
    move(lot.qty, costAtReference(refCost, lot.qty));
  }
}

/** Tira dos lotes (as partes já calculadas) como ajuste. */
function removeFromLots(
  db: Database,
  productId: number,
  allocations: Allocation[],
  adjustmentId: number,
  actor: Actor,
  at: string,
): void {
  for (const part of allocations) {
    insertMovement(
      db,
      {
        productId,
        lotId: part.lotId,
        type: 'adjustment',
        qtyMilli: -part.qtyMilli,
        costCents: -part.costCents,
        adjustmentId,
      },
      actor,
      at,
    );
  }
}

/** O ajuste já gravado com este identificador, para o reenvio; recusa se o conteúdo mudou. */
function recorded(
  db: Database,
  clientId: string | null,
  hash: string,
  reason: AdjustmentReason,
  reused: string,
): AdjustmentResult | null {
  if (clientId === null) return null;
  const existing = db
    .prepare('SELECT id, product_id, request_hash, kind FROM stock_adjustments WHERE client_id = ?')
    .get(clientId) as
    | { id: number; product_id: number; request_hash: string; kind: AdjustmentKind | null }
    | undefined;
  if (existing === undefined) return null;
  if (existing.request_hash !== hash) throw reusedRequest('ADJUSTMENT_REQUEST_REUSED', reused);
  const change = db
    .prepare(
      'SELECT coalesce(sum(qty_milli), 0) AS qty FROM stock_movements WHERE adjustment_id = ?',
    )
    .get(existing.id) as { qty: number };
  return {
    adjustmentId: existing.id,
    productId: existing.product_id,
    reason,
    changeMilli: change.qty,
    balanceMilli: productLedger(db, existing.product_id).totalQtyMilli,
    opening: existing.kind === 'opening',
  };
}

/**
 * A baixa passa do saldo porque parte foi vendida sem estoque. O sistema não sabe se
 * as vendidas eram destas ou de uma entrega que falta lançar: quem sabe é quem está na loja.
 */
function soldWithoutStock(ledger: ProductLedger): AppError {
  const pending = -ledger.lotless.qtyMilli;
  const sold = pending === MILLI_PER_UNIT ? '1 foi vendida' : `${units(pending)} foram vendidas`;
  const total = ledger.totalQtyMilli;
  return invalid(
    'ADJUSTMENT_SOLD_WITHOUT_STOCK',
    `${total > 0 ? `Só dá para baixar ${units(total)}` : 'Não há o que baixar'}: ${sold} sem ` +
      'estoque. Se saíram destas, use Corrigir quantidade e digite o que sobrou. Se eram de uma ' +
      'entrega que falta lançar, lance a mercadoria em Entrada primeiro.',
  );
}

/** Perda, quebra ou vencimento: tira do estoque, nunca deixa negativo. */
export function removeStock(
  db: Database,
  input: RemovalInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): AdjustmentResult {
  if (
    !(ADJUSTMENT_REASONS as readonly string[]).includes(input.reason) ||
    input.reason === 'inventory'
  ) {
    throw invalid(
      'ADJUSTMENT_REASON_REQUIRED',
      'Escolha o motivo da baixa: perda, quebra ou vencido.',
    );
  }
  const reason = input.reason as RemovalReason;
  requireWholeUnits(input.qtyMilli, false);
  const note = validateNote(input.note);
  const today = storeDate(now);
  const clientId = requestClientId(input.clientId, 'ADJUSTMENT_REQUEST_INVALID');
  const hash = requestFingerprint([
    input.productId,
    reason,
    input.qtyMilli,
    input.expiryDate === undefined ? 'automático' : input.expiryDate,
    note,
  ]);
  return inTransaction(db, () => {
    // Reenvio depois de a resposta se perder: devolve a baixa já gravada.
    const done = recorded(
      db,
      clientId,
      hash,
      reason,
      'Esta baixa já foi registrada com outro conteúdo. Confira o estoque do produto.',
    );
    if (done !== null) return done;
    const product = loadProduct(db, input.productId);
    const ledger = productLedger(db, product.id);
    const { expiryDate } = input;
    // A mesma validade que chegou em dias diferentes é uma só, como na tela.
    const lots =
      expiryDate === undefined
        ? ledger.lots
        : ledger.lots.filter((lot) => lot.expiryDate === expiryDate);
    if (expiryDate !== undefined && lots.length === 0) {
      throw invalid('LOT_NOT_AVAILABLE', 'Não há mais nada dessa validade em estoque.');
    }
    const available = lots.reduce((sum, lot) => sum + lot.qtyMilli, 0);
    if (input.qtyMilli > available) {
      throw invalid(
        'ADJUSTMENT_TOO_BIG',
        expiryDate === undefined
          ? `Só há ${units(available)} de ${product.name} em estoque.`
          : `Dessa validade só há ${units(available)} em estoque.`,
      );
    }
    // Nunca deixa negativo, nem com o vendido sem estoque esperando acerto.
    if (input.qtyMilli > ledger.totalQtyMilli) throw soldWithoutStock(ledger);
    const { allocations } = allocateFefo(lots, input.qtyMilli, today, 'removal');
    const at = now.toISOString();
    const adjustmentId = insertAdjustment(
      db,
      {
        productId: product.id,
        reason,
        note,
        countedQtyMilli: null,
        previousQtyMilli: ledger.totalQtyMilli,
        clientId,
        requestHash: clientId === null ? null : hash,
      },
      actor,
      at,
    );
    removeFromLots(db, product.id, allocations, adjustmentId, actor, at);
    recordAudit(
      db,
      {
        actor,
        action: 'stock_adjusted',
        entity: 'product',
        entityId: product.id,
        details: {
          name: product.name,
          reason,
          qtyMilli: -input.qtyMilli,
          lots: allocations.map((part) => ({ lotId: part.lotId, qtyMilli: part.qtyMilli })),
          ...(note === null ? {} : { note }),
        },
        ip,
      },
      now,
    );
    return {
      adjustmentId,
      productId: product.id,
      reason,
      changeMilli: -input.qtyMilli,
      balanceMilli: ledger.totalQtyMilli - input.qtyMilli,
      opening: false,
    };
  });
}

/**
 * Contagem (inventário): o estoque fica igual ao contado. O negativo pendente volta a zero
 * (a venda tirou o que existia, afinal); depois, faltando, sai dos lotes (vencidos
 * primeiro); sobrando, vira um lote novo com o custo de referência.
 */
export function countStock(
  db: Database,
  input: CountInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): AdjustmentResult {
  requireWholeUnits(input.countedQtyMilli, true);
  const note = validateNote(input.note);
  const today = storeDate(now);
  const clientId = requestClientId(input.clientId, 'ADJUSTMENT_REQUEST_INVALID');
  const hash = requestFingerprint([
    input.productId,
    'inventory',
    input.countedQtyMilli,
    input.expiryDate,
    note,
  ]);
  return inTransaction(db, () => {
    const done = recorded(
      db,
      clientId,
      hash,
      'inventory',
      'Esta contagem já foi registrada com outro número. Confira o estoque do produto.',
    );
    if (done !== null) return done;
    const product = loadProduct(db, input.productId);
    const ledger = productLedger(db, product.id);
    // Uma venda em outro aparelho no meio da contagem seria apagada por ela.
    const expected = input.expectedBalanceMilli;
    if (expected !== undefined && expected !== ledger.totalQtyMilli) {
      throw new AppError(
        'COUNT_BALANCE_CHANGED',
        `O estoque mudou enquanto você contava: o sistema tinha ${units(expected)} e agora tem ` +
          `${units(ledger.totalQtyMilli)}. Confira a prateleira e corrija de novo.`,
        { status: 409, details: { balanceMilli: ledger.totalQtyMilli } },
      );
    }
    // O negativo pendente (vendido sem estoque lançado) sai primeiro dos lotes que existem,
    // vencidos antes: as unidades vendidas saíram deles (ex.: o lote vencido que a venda
    // pula). Sem isso, a contagem que confere com o saldo tirava essas unidades dos lotes
    // como perda, e o custo delas entrava duas vezes: na venda e na perda.
    const pendingQty = Math.max(0, -ledger.lotless.qtyMilli);
    const settle =
      pendingQty > 0 ? allocateFefo(ledger.lots, pendingQty, today, 'removal').allocations : [];
    const lots = ledger.lots.map((lot) => {
      const taken = settle.find((part) => part.lotId === lot.lotId);
      return taken === undefined
        ? lot
        : {
            ...lot,
            qtyMilli: lot.qtyMilli - taken.qtyMilli,
            costCents: lot.costCents - taken.costCents,
          };
    });
    const surplus = countSurplus(
      input.countedQtyMilli,
      ledger.lots.reduce((sum, lot) => sum + lot.qtyMilli, 0),
      ledger.lotless.qtyMilli,
    );

    let expiryDate: string | null = null;
    if (surplus > 0 && product.tracksExpiry) {
      if (input.expiryDate === null || !/^\d{4}-\d{2}-\d{2}$/.test(input.expiryDate)) {
        throw invalid(
          'COUNT_EXPIRY_REQUIRED',
          `Digite a validade do que há a mais (${units(surplus)}).`,
        );
      }
      // Data que não existe (ex.: 30/02): recusada com mensagem, não pelo banco.
      const parsed = new Date(`${input.expiryDate}T00:00:00Z`);
      if (
        Number.isNaN(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== input.expiryDate
      ) {
        throw invalid('COUNT_EXPIRY_INVALID', 'Validade inválida; confira a data.');
      }
      if (input.expiryDate < today) {
        throw invalid('COUNT_EXPIRY_PAST', 'A validade já passou; confira a data.');
      }
      expiryDate = input.expiryDate;
    }

    const at = now.toISOString();
    const opening = isOpeningCount(db, product.id, surplus, now);
    const adjustmentId = insertAdjustment(
      db,
      {
        productId: product.id,
        kind: opening ? 'opening' : null,
        reason: 'inventory',
        note,
        countedQtyMilli: input.countedQtyMilli,
        previousQtyMilli: ledger.totalQtyMilli,
        clientId,
        requestHash: clientId === null ? null : hash,
      },
      actor,
      at,
    );
    // Regularização ligada à contagem: o lote cede pelo custo dele, e o lado sem lote recebe
    // a parte proporcional do custo pendente (como na entrada).
    let leftQty = pendingQty;
    let leftCost = Math.max(0, -ledger.lotless.costCents);
    for (const part of settle) {
      const share = proportionalCost(leftCost, leftQty, part.qtyMilli);
      insertMovement(
        db,
        {
          productId: product.id,
          lotId: part.lotId,
          type: 'settlement',
          qtyMilli: -part.qtyMilli,
          costCents: -part.costCents,
          adjustmentId,
        },
        actor,
        at,
      );
      insertMovement(
        db,
        {
          productId: product.id,
          lotId: null,
          type: 'settlement',
          qtyMilli: part.qtyMilli,
          costCents: share,
          adjustmentId,
        },
        actor,
        at,
      );
      leftQty -= part.qtyMilli;
      leftCost -= share;
    }
    // O que os lotes não cobriram volta a zero (o negativo pendente some).
    if (leftQty > 0) {
      insertMovement(
        db,
        {
          productId: product.id,
          lotId: null,
          type: 'adjustment',
          qtyMilli: leftQty,
          costCents: leftCost,
          adjustmentId,
        },
        actor,
        at,
      );
    }
    if (surplus < 0) {
      const { allocations } = allocateFefo(lots, -surplus, today, 'removal');
      removeFromLots(db, product.id, allocations, adjustmentId, actor, at);
    } else if (surplus > 0) {
      const cost = costAtReference(product.refCost, surplus);
      const lotId = insertLot(
        db,
        { productId: product.id, adjustmentId, expiryDate, qtyMilli: surplus, costCents: cost },
        at,
      );
      insertMovement(
        db,
        {
          productId: product.id,
          lotId,
          type: 'adjustment',
          qtyMilli: surplus,
          costCents: cost,
          adjustmentId,
        },
        actor,
        at,
      );
    }
    const change = input.countedQtyMilli - ledger.totalQtyMilli;
    recordAudit(
      db,
      {
        actor,
        action: 'stock_counted',
        entity: 'product',
        entityId: product.id,
        details: {
          name: product.name,
          countedQtyMilli: input.countedQtyMilli,
          previousQtyMilli: ledger.totalQtyMilli,
          changeMilli: change,
          ...(opening ? { opening } : {}),
          ...(note === null ? {} : { note }),
        },
        ip,
      },
      now,
    );
    return {
      adjustmentId,
      productId: product.id,
      reason: 'inventory',
      changeMilli: change,
      balanceMilli: input.countedQtyMilli,
      opening,
    };
  });
}
