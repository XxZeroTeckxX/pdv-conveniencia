// Entrada de mercadoria: cada linha vira um lote; o negativo do
// produto é regularizado pelo lote novo; o custo de referência passa a ser o da entrada.
// Desfazer só enquanto nada dos lotes saiu, com movimentações inversas: o que ela mesma acertou
// volta a ser vendido sem estoque. O reenvio com o mesmo identificador devolve a entrada
// já gravada.
import {
  checkCode,
  entryQuantity,
  formatQuantity,
  MAX_ENTRY_LINE_COST_CENTS,
  MAX_UNIT_COST,
  MAX_ENTRY_LINES,
  MAX_STOCK_QTY_MILLI,
  MILLI_PER_UNIT,
  proportionalCost,
  STOCK_NOTE_MAX_LENGTH,
  storeDate,
  unitCostOf,
} from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { requestClientId, requestFingerprint, reusedRequest } from '../request-ids.ts';
import { giveCostToCounted } from './adjustments.ts';
import { insertMovement, productLedger } from './ledger.ts';

export interface EntryLineInput {
  productId: number;
  /** O código lido (unidade ou fardo); vazio = unidades. O tamanho da embalagem vem dele. */
  packCode: string | null;
  /** O tamanho da embalagem que a tela mostrou: se mudou no cadastro, a entrada é recusada. */
  packFactorMilli?: number | undefined;
  packs: number;
  totalCostCents: number;
  expiryDate: string | null;
}

export interface EntryInput {
  /** Gerado na tela; o mesmo no reenvio. Vazio nos pedidos de antes da 1.2.1. */
  clientId?: string | undefined;
  note: string | null;
  lines: EntryLineInput[];
}

export interface EntryLine {
  lotId: number;
  productId: number;
  productName: string;
  packCode: string | null;
  packFactorMilli: number;
  packs: number;
  qtyMilli: number;
  totalCostCents: number;
  expiryDate: string | null;
  /** Quantas desta linha já tinham sido vendidas sem estoque: entraram e saíram na hora. */
  settledMilli: number;
}

export interface CostUpdate {
  productId: number;
  productName: string;
  from: number;
  to: number;
}

export interface Entry {
  id: number;
  note: string | null;
  actor: string;
  at: string;
  reversedAt: string | null;
  reversedBy: string | null;
  /** Ainda dá para desfazer: nada dos lotes saiu depois (venda, ajuste ou contagem). */
  canUndo: boolean;
  totalCostCents: number;
  lines: EntryLine[];
}

function invalid(code: string, message: string): AppError {
  return new AppError(code, message);
}

function isInteger(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

interface ProductInfo {
  id: number;
  name: string;
  active: boolean;
  tracksExpiry: boolean;
  refCost: number;
}

function loadProduct(db: Database, id: number): ProductInfo {
  const row = db
    .prepare('SELECT id, name, active, tracks_expiry, ref_cost FROM products WHERE id = ?')
    .get(id) as
    | { id: number; name: string; active: number; tracks_expiry: number; ref_cost: number }
    | undefined;
  if (row === undefined) {
    throw new AppError('PRODUCT_NOT_FOUND', 'Produto não encontrado.', { status: 404 });
  }
  return {
    id: row.id,
    name: row.name,
    active: row.active === 1,
    tracksExpiry: row.tracks_expiry === 1,
    refCost: row.ref_cost,
  };
}

interface ValidLine {
  product: ProductInfo;
  packCode: string | null;
  packFactorMilli: number;
  packs: number;
  qtyMilli: number;
  totalCostCents: number;
  expiryDate: string | null;
}

function validateLine(db: Database, line: EntryLineInput, index: number, today: string): ValidLine {
  const product = loadProduct(db, line.productId);
  const where = `Linha ${String(index + 1)} (${product.name})`;
  // A tela leva o cursor até a linha; o que mudou no cadastro com a entrada aberta vai junto
  //.
  const invalid = (code: string, message: string, now: Record<string, unknown> = {}): AppError =>
    new AppError(code, message, { details: { line: index, ...now } });
  if (!product.active) {
    throw invalid('PRODUCT_INACTIVE', `${where}: o produto está fora de linha.`);
  }
  let packCode: string | null = null;
  let packFactorMilli = MILLI_PER_UNIT;
  if (line.packCode !== null && line.packCode.trim() !== '') {
    const checked = checkCode(line.packCode);
    const row = checked.ok
      ? (db
          .prepare('SELECT factor_milli FROM product_codes WHERE code = ? AND product_id = ?')
          .get(checked.code, product.id) as { factor_milli: number } | undefined)
      : undefined;
    if (!checked.ok || row === undefined) {
      throw invalid(
        'ENTRY_CODE_INVALID',
        `${where}: o código ${line.packCode} não é deste produto.`,
      );
    }
    packCode = checked.code;
    packFactorMilli = row.factor_milli;
  }
  if (line.packFactorMilli !== undefined && line.packFactorMilli !== packFactorMilli) {
    throw invalid(
      'ENTRY_PACK_CHANGED',
      `${where}: a embalagem agora tem ${formatQuantity(packFactorMilli)} unidades, e não ` +
        `${formatQuantity(line.packFactorMilli)}. Confira a quantidade e o custo.`,
      { packFactorMilli },
    );
  }
  if (!isInteger(line.packs, 1, MAX_STOCK_QTY_MILLI)) {
    throw invalid('ENTRY_QTY_INVALID', `${where}: digite quantos chegaram.`);
  }
  const qtyMilli = entryQuantity(line.packs, packFactorMilli);
  if (qtyMilli > MAX_STOCK_QTY_MILLI) {
    throw invalid(
      'ENTRY_QTY_INVALID',
      `${where}: no máximo ${formatQuantity(MAX_STOCK_QTY_MILLI)} unidades.`,
    );
  }
  if (!isInteger(line.totalCostCents, 0, MAX_ENTRY_LINE_COST_CENTS)) {
    throw invalid('ENTRY_COST_INVALID', `${where}: custo inválido.`);
  }
  // O custo por unidade vira o custo de referência, que tem limite no banco.
  if (unitCostOf(line.totalCostCents, qtyMilli) > MAX_UNIT_COST) {
    throw invalid(
      'ENTRY_COST_INVALID',
      `${where}: o custo por unidade passa de R$ 100.000,00. Confira o valor.`,
    );
  }
  let expiryDate: string | null = null;
  if (product.tracksExpiry) {
    if (line.expiryDate === null || !/^\d{4}-\d{2}-\d{2}$/.test(line.expiryDate)) {
      throw invalid('ENTRY_EXPIRY_REQUIRED', `${where}: digite a validade.`, {
        tracksExpiry: true,
      });
    }
    const parsed = new Date(`${line.expiryDate}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== line.expiryDate) {
      throw invalid('ENTRY_EXPIRY_INVALID', `${where}: validade inválida.`);
    }
    if (line.expiryDate < today) {
      throw invalid('ENTRY_EXPIRY_PAST', `${where}: a validade já passou; confira a data.`);
    }
    expiryDate = line.expiryDate;
  } else if (line.expiryDate !== null) {
    throw invalid('ENTRY_EXPIRY_NOT_TRACKED', `${where}: este produto não tem mais validade.`, {
      tracksExpiry: false,
    });
  }
  return {
    product,
    packCode,
    packFactorMilli,
    packs: line.packs,
    qtyMilli,
    totalCostCents: line.totalCostCents,
    expiryDate,
  };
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

interface NewLot {
  lotId: number;
  qtyMilli: number;
  costCents: number;
  expiryDate: string | null;
}

/** O que vence antes primeiro; sem validade, por último. */
function byExpiry(a: NewLot, b: NewLot): number {
  const [first, second] = [a.expiryDate ?? '9999-12-31', b.expiryDate ?? '9999-12-31'];
  return first === second ? a.lotId - b.lotId : first < second ? -1 : 1;
}

/**
 * Regulariza o negativo do produto com os lotes novos dele, o que vence antes
 * primeiro, como a venda faria se a mercadoria já estivesse lançada: cada lote cobre
 * o que puder; o lado sem lote recebe a parte proporcional do custo pendente, para voltar a
 * zero quando tudo for coberto.
 */
function settleNegative(
  db: Database,
  productId: number,
  newLots: NewLot[],
  entryId: number,
  actor: Actor,
  at: string,
): number {
  const { lotless } = productLedger(db, productId);
  let pendingQty = -lotless.qtyMilli;
  let pendingCost = -lotless.costCents;
  let settled = 0;
  for (const lot of newLots.toSorted(byExpiry)) {
    if (pendingQty <= 0) break;
    const take = Math.min(pendingQty, lot.qtyMilli);
    const lotCost = proportionalCost(lot.costCents, lot.qtyMilli, take);
    const pendingShare = proportionalCost(pendingCost, pendingQty, take);
    insertMovement(
      db,
      {
        productId,
        lotId: lot.lotId,
        type: 'settlement',
        qtyMilli: -take,
        costCents: -lotCost,
        entryId,
      },
      actor,
      at,
    );
    insertMovement(
      db,
      {
        productId,
        lotId: null,
        type: 'settlement',
        qtyMilli: take,
        costCents: pendingShare,
        entryId,
      },
      actor,
      at,
    );
    lot.qtyMilli -= take;
    lot.costCents -= lotCost;
    pendingQty -= take;
    pendingCost -= pendingShare;
    settled += take;
  }
  return settled;
}

export function createEntry(
  db: Database,
  input: EntryInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): Entry {
  const note = validateNote(input.note);
  if (input.lines.length === 0) throw invalid('ENTRY_EMPTY', 'A entrada não tem nenhum produto.');
  if (input.lines.length > MAX_ENTRY_LINES) {
    throw invalid('ENTRY_TOO_BIG', `No máximo ${String(MAX_ENTRY_LINES)} produtos por entrada.`);
  }
  const today = storeDate(now);
  const clientId = requestClientId(input.clientId, 'ENTRY_REQUEST_INVALID');
  const hash = requestFingerprint([
    note,
    input.lines.map((line) => [
      line.productId,
      line.packCode,
      line.packs,
      line.totalCostCents,
      line.expiryDate,
    ]),
  ]);
  return inTransaction(db, () => {
    // Reenvio depois de a resposta se perder: devolve a entrada já gravada.
    if (clientId !== null) {
      const existing = db
        .prepare('SELECT id, request_hash FROM stock_entries WHERE client_id = ?')
        .get(clientId) as { id: number; request_hash: string } | undefined;
      if (existing !== undefined) {
        if (existing.request_hash !== hash) {
          throw reusedRequest(
            'ENTRY_REQUEST_REUSED',
            'Esta entrada já foi para o estoque na primeira tentativa, como estava antes. ' +
              'Confira em Entradas anteriores e deixe aqui só o que faltou.',
          );
        }
        return requireEntry(db, existing.id);
      }
    }
    const lines = input.lines.map((line, index) => validateLine(db, line, index, today));
    const at = now.toISOString();
    const entryId = Number(
      db
        .prepare(
          'INSERT INTO stock_entries (note, user_id, actor, at, client_id, request_hash) ' +
            'VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(note, actor.userId, actor.name, at, clientId, clientId === null ? null : hash)
        .lastInsertRowid,
    );
    const insertLot = db.prepare(
      'INSERT INTO stock_lots (product_id, entry_id, pack_code, pack_factor_milli, packs, ' +
        'expiry_date, initial_qty_milli, total_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const byProduct = new Map<number, { product: ProductInfo; lots: NewLot[] }>();
    for (const line of lines) {
      const lotId = Number(
        insertLot.run(
          line.product.id,
          entryId,
          line.packCode,
          line.packFactorMilli,
          line.packs,
          line.expiryDate,
          line.qtyMilli,
          line.totalCostCents,
          at,
        ).lastInsertRowid,
      );
      insertMovement(
        db,
        {
          productId: line.product.id,
          lotId,
          type: 'entry',
          qtyMilli: line.qtyMilli,
          costCents: line.totalCostCents,
          entryId,
        },
        actor,
        at,
      );
      const group = byProduct.get(line.product.id) ?? { product: line.product, lots: [] };
      group.lots.push({
        lotId,
        qtyMilli: line.qtyMilli,
        costCents: line.totalCostCents,
        expiryDate: line.expiryDate,
      });
      byProduct.set(line.product.id, group);
    }

    const costUpdates: CostUpdate[] = [];
    const settlements: { productId: number; qtyMilli: number }[] = [];
    for (const { product, lots } of byProduct.values()) {
      // Custo de referência = custo por unidade desta entrada (média das linhas do produto).
      const totalQty = lots.reduce((sum, lot) => sum + lot.qtyMilli, 0);
      const totalCost = lots.reduce((sum, lot) => sum + lot.costCents, 0);
      const newRefCost = unitCostOf(totalCost, totalQty);
      const settled = settleNegative(db, product.id, lots, entryId, actor, at);
      if (settled > 0) settlements.push({ productId: product.id, qtyMilli: settled });
      if (newRefCost !== product.refCost) {
        db.prepare('UPDATE products SET ref_cost = ?, updated_at = ? WHERE id = ?').run(
          newRefCost,
          at,
          product.id,
        );
        db.prepare(
          'INSERT INTO price_history (product_id, field, code, old_value, new_value, user_id, actor, at, entry_id) ' +
            "VALUES (?, 'cost', NULL, ?, ?, ?, ?, ?, ?)",
        ).run(product.id, product.refCost, newRefCost, actor.userId, actor.name, at, entryId);
        if (product.refCost === 0) giveCostToCounted(db, product.id, newRefCost, actor, at);
        costUpdates.push({
          productId: product.id,
          productName: product.name,
          from: product.refCost,
          to: newRefCost,
        });
      }
    }

    recordAudit(
      db,
      {
        actor,
        action: 'stock_entry_created',
        entity: 'stock_entry',
        entityId: entryId,
        details: {
          note,
          lines: lines.map((line) => ({
            productId: line.product.id,
            name: line.product.name,
            qtyMilli: line.qtyMilli,
            totalCostCents: line.totalCostCents,
            expiryDate: line.expiryDate,
          })),
          ...(costUpdates.length > 0 ? { costUpdates } : {}),
          ...(settlements.length > 0 ? { settlements } : {}),
        },
        ip,
      },
      now,
    );
    return requireEntry(db, entryId);
  });
}

interface EntryRow {
  id: number;
  note: string | null;
  actor: string;
  at: string;
  reversed_at: string | null;
  reversed_by: string | null;
}

interface LineRow {
  settled_milli: number;
  lot_id: number;
  product_id: number;
  product_name: string;
  pack_code: string | null;
  pack_factor_milli: number | null;
  packs: number | null;
  initial_qty_milli: number;
  total_cost_cents: number;
  expiry_date: string | null;
}

/**
 * Algo além da própria entrada mexeu nos lotes dela? O vendido sem estoque que ela mesma
 * acertou não conta: sem isso, quase toda entrada da loja nascia sem "Desfazer".
 */
function entryWasUsed(db: Database, entryId: number): boolean {
  const row = db
    .prepare(
      'SELECT 1 FROM stock_lots l JOIN stock_movements m ON m.lot_id = l.id ' +
        'WHERE l.entry_id = ? AND m.entry_id IS NOT l.entry_id LIMIT 1',
    )
    .get(entryId);
  return row !== undefined;
}

export function getEntry(db: Database, id: number): Entry | null {
  const row = db
    .prepare('SELECT id, note, actor, at, reversed_at, reversed_by FROM stock_entries WHERE id = ?')
    .get(id) as EntryRow | undefined;
  if (row === undefined) return null;
  const lines = db
    .prepare(
      'SELECT l.id AS lot_id, l.product_id, p.name AS product_name, l.pack_code, l.pack_factor_milli, ' +
        'l.packs, l.initial_qty_milli, l.total_cost_cents, l.expiry_date, ' +
        '(SELECT -coalesce(sum(m.qty_milli), 0) FROM stock_movements m ' +
        "WHERE m.lot_id = l.id AND m.type = 'settlement' AND m.entry_id = l.entry_id) AS settled_milli " +
        'FROM stock_lots l JOIN products p ON p.id = l.product_id WHERE l.entry_id = ? ORDER BY l.id',
    )
    .all(id) as unknown as LineRow[];
  return {
    id: row.id,
    note: row.note,
    actor: row.actor,
    at: row.at,
    reversedAt: row.reversed_at,
    reversedBy: row.reversed_by,
    canUndo: row.reversed_at === null && !entryWasUsed(db, id),
    totalCostCents: lines.reduce((sum, line) => sum + line.total_cost_cents, 0),
    lines: lines.map((line) => ({
      lotId: line.lot_id,
      productId: line.product_id,
      productName: line.product_name,
      packCode: line.pack_code,
      packFactorMilli: line.pack_factor_milli ?? MILLI_PER_UNIT,
      packs: line.packs ?? line.initial_qty_milli / MILLI_PER_UNIT,
      qtyMilli: line.initial_qty_milli,
      totalCostCents: line.total_cost_cents,
      expiryDate: line.expiry_date,
      settledMilli: line.settled_milli,
    })),
  };
}

function requireEntry(db: Database, id: number): Entry {
  const entry = getEntry(db, id);
  if (entry === null) {
    throw new AppError('ENTRY_NOT_FOUND', 'Entrada não encontrada.', { status: 404 });
  }
  return entry;
}

export interface EntrySummary {
  id: number;
  note: string | null;
  actor: string;
  at: string;
  reversedAt: string | null;
  lineCount: number;
  totalCostCents: number;
}

/** Da mais nova para a mais antiga; página seguinte com `beforeId`. */
export function listEntries(
  db: Database,
  query: { beforeId?: number | undefined; limit?: number | undefined } = {},
): EntrySummary[] {
  const limit = query.limit ?? 50;
  const rows = db
    .prepare(
      'SELECT e.id, e.note, e.actor, e.at, e.reversed_at, COUNT(l.id) AS line_count, ' +
        'COALESCE(SUM(l.total_cost_cents), 0) AS total_cost FROM stock_entries e ' +
        'LEFT JOIN stock_lots l ON l.entry_id = e.id ' +
        (query.beforeId === undefined ? '' : 'WHERE e.id < ? ') +
        'GROUP BY e.id ORDER BY e.id DESC LIMIT ?',
    )
    .all(
      ...(query.beforeId === undefined ? [] : [query.beforeId]),
      limit,
    ) as unknown as (EntryRow & {
    line_count: number;
    total_cost: number;
  })[];
  return rows.map((row) => ({
    id: row.id,
    note: row.note,
    actor: row.actor,
    at: row.at,
    reversedAt: row.reversed_at,
    lineCount: row.line_count,
    totalCostCents: row.total_cost,
  }));
}

/**
 * A vez em que uma entrada e um custo digitado foram gravados: a posição na auditoria, que
 * guarda os dois na mesma fila. A hora não serve: ela anda para trás quando o relógio do
 * Windows é acertado.
 */
const ENTRY_TURN =
  'SELECT max(a.id) FROM audit_log a WHERE a.at = e.at ' +
  "AND a.action = 'stock_entry_created' AND a.entity_id = CAST(e.id AS TEXT)";
const EDIT_TURN =
  "SELECT max(a.id) FROM audit_log a WHERE a.at = h.at AND a.entity = 'product' " +
  'AND a.entity_id = CAST(h.product_id AS TEXT) ' +
  "AND (a.action = 'product_created') = (h.old_value IS NULL)";

/**
 * Custo de referência depois de desfazer a entrada: o da fonte válida mais
 * recente do custo, que é uma mudança à mão no cadastro ou uma entrada ainda não desfeita.
 * - Se depois desta entrada veio outra fonte (outra entrada que vale, mesmo com o mesmo custo,
 *   ou uma mudança à mão), o custo atual já é dela: fica (`null`).
 * - Senão, volta o da fonte anterior a esta entrada; sem nenhuma, o custo de antes dela (o
 *   "de" da mudança que ela gravou), ou fica, se ela não mudou o custo.
 * Olhar só a última linha do histórico errava: uma entrada com o mesmo custo não grava
 * linha, e o desfazer de outra entrada grava.
 */
function referenceCostAfterUndo(db: Database, productId: number, entry: Entry): number | null {
  const { turn } = db
    .prepare(`SELECT coalesce((${ENTRY_TURN}), 0) AS turn FROM stock_entries e WHERE e.id = ?`)
    .get(entry.id) as { turn: number };
  const laterEntry = db
    .prepare(
      'SELECT 1 FROM stock_entries e JOIN stock_lots l ON l.entry_id = e.id ' +
        'WHERE l.product_id = ? AND e.reversed_at IS NULL AND e.id > ? LIMIT 1',
    )
    .get(productId, entry.id);
  // O último custo digitado: se veio depois da entrada, é o que vale.
  const edit = db
    .prepare(
      `SELECT h.new_value, coalesce((${EDIT_TURN}), 0) AS turn FROM price_history h ` +
        "WHERE h.product_id = ? AND h.field = 'cost' AND h.entry_id IS NULL " +
        'ORDER BY h.id DESC LIMIT 1',
    )
    .get(productId) as { new_value: number; turn: number } | undefined;
  if (laterEntry !== undefined || (edit !== undefined && edit.turn > turn)) return null;

  const previousEntry = db
    .prepare(
      `SELECT coalesce((${ENTRY_TURN}), 0) AS turn, ` +
        'sum(l.total_cost_cents) AS cost, sum(l.initial_qty_milli) AS qty ' +
        'FROM stock_entries e JOIN stock_lots l ON l.entry_id = e.id ' +
        'WHERE l.product_id = ? AND e.reversed_at IS NULL AND e.id < ? ' +
        'GROUP BY e.id ORDER BY e.id DESC LIMIT 1',
    )
    .get(productId, entry.id) as { turn: number; cost: number; qty: number } | undefined;
  if (previousEntry !== undefined && (edit === undefined || previousEntry.turn >= edit.turn)) {
    return unitCostOf(previousEntry.cost, previousEntry.qty);
  }
  if (edit !== undefined) return edit.new_value;
  const own = db
    .prepare(
      "SELECT old_value FROM price_history WHERE product_id = ? AND field = 'cost' AND entry_id = ? " +
        'ORDER BY id LIMIT 1',
    )
    .get(productId, entry.id) as { old_value: number } | undefined;
  return own?.old_value ?? null;
}

/**
 * O vendido sem estoque que a entrada acertou volta a ficar sem lote. Se outra entrada veio
 * depois dela, acerta no lugar: é o que teria feito se esta nunca tivesse existido.
 */
function undoSettlements(db: Database, entry: Entry, actor: Actor, at: string): void {
  const settled = db
    .prepare(
      'SELECT product_id, lot_id, qty_milli, cost_cents FROM stock_movements ' +
        "WHERE entry_id = ? AND type = 'settlement' ORDER BY id",
    )
    .all(entry.id) as {
    product_id: number;
    lot_id: number | null;
    qty_milli: number;
    cost_cents: number;
  }[];
  for (const movement of settled) {
    insertMovement(
      db,
      {
        productId: movement.product_id,
        lotId: movement.lot_id,
        type: 'settlement',
        qtyMilli: -movement.qty_milli,
        costCents: -movement.cost_cents,
        entryId: entry.id,
      },
      actor,
      at,
    );
  }
  const later = db.prepare(
    'SELECT l.id, l.entry_id FROM stock_lots l JOIN stock_entries e ON e.id = l.entry_id ' +
      'WHERE l.product_id = ? AND l.entry_id > ? AND e.reversed_at IS NULL ORDER BY l.entry_id',
  );
  for (const productId of new Set(settled.map((movement) => movement.product_id))) {
    const { lots } = productLedger(db, productId);
    const byEntry = Map.groupBy(
      later.all(productId, entry.id) as { id: number; entry_id: number }[],
      (row) => row.entry_id,
    );
    for (const [entryId, rows] of byEntry) {
      const ids = new Set(rows.map((row) => row.id));
      const left = lots.filter((lot) => ids.has(lot.lotId));
      settleNegative(db, productId, left, entryId, actor, at);
    }
  }
}

/**
 * Desfaz uma entrada lançada errada: só enquanto nada dos lotes dela saiu depois.
 * Grava a saída inversa de cada lote e devolve o custo de referência que a entrada mudou, se
 * ninguém o mudou depois.
 */
export function undoEntry(
  db: Database,
  entryId: number,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): Entry {
  return inTransaction(db, () => {
    const entry = requireEntry(db, entryId);
    if (entry.reversedAt !== null) {
      throw new AppError('ENTRY_ALREADY_REVERSED', 'Esta entrada já foi desfeita.', {
        status: 409,
      });
    }
    if (entryWasUsed(db, entryId)) {
      throw new AppError(
        'ENTRY_IN_USE',
        'Não dá para desfazer: parte desta entrada já saiu do estoque. ' +
          'Abra o produto e use Corrigir quantidade.',
        { status: 409 },
      );
    }
    const at = now.toISOString();
    undoSettlements(db, entry, actor, at);
    for (const line of entry.lines) {
      insertMovement(
        db,
        {
          productId: line.productId,
          lotId: line.lotId,
          type: 'entry_reversal',
          qtyMilli: -line.qtyMilli,
          costCents: -line.totalCostCents,
          entryId,
        },
        actor,
        at,
      );
    }
    db.prepare('UPDATE stock_entries SET reversed_at = ?, reversed_by = ? WHERE id = ?').run(
      at,
      actor.name,
      entryId,
    );

    const restored: CostUpdate[] = [];
    for (const productId of new Set(entry.lines.map((line) => line.productId))) {
      const product = db
        .prepare('SELECT name, ref_cost FROM products WHERE id = ?')
        .get(productId) as { name: string; ref_cost: number };
      const value = referenceCostAfterUndo(db, productId, entry);
      if (value === null || value === product.ref_cost) continue;
      db.prepare('UPDATE products SET ref_cost = ?, updated_at = ? WHERE id = ?').run(
        value,
        at,
        productId,
      );
      db.prepare(
        'INSERT INTO price_history (product_id, field, code, old_value, new_value, user_id, actor, at, entry_id) ' +
          "VALUES (?, 'cost', NULL, ?, ?, ?, ?, ?, ?)",
      ).run(productId, product.ref_cost, value, actor.userId, actor.name, at, entryId);
      restored.push({ productId, productName: product.name, from: product.ref_cost, to: value });
    }

    recordAudit(
      db,
      {
        actor,
        action: 'stock_entry_reversed',
        entity: 'stock_entry',
        entityId: entryId,
        details: {
          lines: entry.lines.map((line) => ({
            productId: line.productId,
            name: line.productName,
            qtyMilli: line.qtyMilli,
          })),
          ...(restored.length > 0 ? { costRestored: restored } : {}),
        },
        ip,
      },
      now,
    );
    return requireEntry(db, entryId);
  });
}
