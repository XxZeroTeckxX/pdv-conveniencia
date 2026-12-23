// Cancelamento e devolução. Cancelamento é a venda inteira (o que
// ainda resta dela); devolução é parte, por unidade. O reembolso sai no caixa aberto agora,
// em uma ou mais formas; a venda de outro dia e o caixa dela não mudam. "Volta ao estoque"
// devolve as unidades aos lotes de onde saíram, pelo custo com que saíram; senão, ficam
// como perda (o custo fica registrado para o relatório de lucro). A parte vendida sem
// estoque volta para o que a cobriu depois.
import {
  checkRefunds,
  formatQuantity,
  MILLI_PER_UNIT,
  proportionalCost,
  reasonProblem,
  refundShare,
  sumCents,
  type RefundInput,
  type ReturnKind,
} from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { requireOpenSession } from '../cash/sessions.ts';
import { cashSummary } from '../cash/summary.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { requestClientId, requestFingerprint, reusedRequest } from '../request-ids.ts';
import { createReturnedLot } from '../stock/adjustments.ts';
import {
  abatePending,
  forgetLost,
  replayCovers,
  takeCovered,
  type Covers,
} from '../stock/covers.ts';
import { insertMovement, productLedger } from '../stock/ledger.ts';
import { getSale, type Sale } from './sales.ts';

export interface ReturnRequest {
  /**
   * Gerado na tela, o mesmo se o pedido for reenviado: devolve o que já foi gravado
   * em vez de gravar de novo. Vazio nos pedidos de antes.
   */
  clientId?: string | null | undefined;
  /**
   * Quantas devoluções a venda tinha na tela. Se outro aparelho fez mais uma no meio, os
   * valores da janela já não valem: recusa com uma mensagem clara.
   */
  seenReturns?: number | undefined;
  reason: string;
  note: string | null;
  /** "Volta ao estoque?" (padrão sim). */
  restock: boolean;
  refunds: RefundInput[];
}

export interface ReturnLineInput {
  lineNo: number;
  /** Unidades do produto a devolver, em milésimos (de um fardo de 12, até 12000). */
  qtyMilli: number;
}

interface ItemRow {
  id: number;
  line_no: number;
  product_id: number;
  description: string;
  qty_milli: number;
  net_cents: number;
  cost_cents: number;
  returned_qty: number;
  refunded: number;
  returned_cost: number;
}

interface Planned {
  item: ItemRow;
  qtyMilli: number;
  refundCents: number;
}

/** Unidades e o custo delas. */
interface Share {
  qtyMilli: number;
  costCents: number;
}

/** De onde saíram unidades da linha: um lote, ou a parte vendida sem estoque (`null`). */
interface Origin extends Share {
  lotId: number | null;
}

interface Movement extends Share {
  lotId: number | null;
}

interface Restock {
  /** O que volta a um lote, ou abate o que o produto ainda tem por lançar. */
  movements: Movement[];
  /** O que não tem lote para onde voltar: vira um lote. */
  newLot: Share;
  /** Custo das unidades devolvidas na venda: o das origens de onde elas saíram. */
  costCents: number;
}

function items(db: Database, saleId: number): ItemRow[] {
  return db
    .prepare(
      'SELECT i.id, i.line_no, i.product_id, i.description, i.qty_milli, i.net_cents, i.cost_cents, ' +
        'coalesce(sum(r.qty_milli), 0) AS returned_qty, coalesce(sum(r.refund_cents), 0) AS refunded, ' +
        'coalesce(sum(r.cost_cents), 0) AS returned_cost ' +
        'FROM sale_items i LEFT JOIN return_items r ON r.sale_item_id = i.id ' +
        'WHERE i.sale_id = ? GROUP BY i.id ORDER BY i.line_no',
    )
    .all(saleId) as unknown as ItemRow[];
}

function plan(item: ItemRow, qtyMilli: number): Planned {
  const left = {
    qtyMilli: item.qty_milli - item.returned_qty,
    netCents: item.net_cents - item.refunded,
  };
  return { item, qtyMilli, refundCents: refundShare(left, qtyMilli) };
}

/** Tira unidades da origem e devolve o custo delas (a última parte leva o resto exato). */
function takeFrom(origin: Share, qtyMilli: number): number {
  if (qtyMilli === 0) return 0;
  const cost = proportionalCost(origin.costCents, origin.qtyMilli, qtyMilli);
  origin.qtyMilli -= qtyMilli;
  origin.costCents -= cost;
  return cost;
}

/** O mesmo, começando pela primeira origem que ainda tem unidades. */
function takeInOrder(origins: readonly Origin[], qtyMilli: number): number {
  let missing = qtyMilli;
  let cost = 0;
  for (const origin of origins) {
    const take = Math.min(missing, origin.qtyMilli);
    cost += takeFrom(origin, take);
    missing -= take;
  }
  return cost;
}

/**
 * O que resta de cada origem da linha, na ordem em que volta: primeiro a parte vendida sem
 * estoque, que foi a última; depois os lotes, da última baixa à primeira. Refaz as devoluções
 * anteriores nesta mesma ordem.
 */
function originsLeft(db: Database, item: ItemRow): { origins: Origin[]; covers: Covers | null } {
  const sold = db
    .prepare(
      'SELECT lot_id, -sum(qty_milli) AS qty, -sum(cost_cents) AS cost FROM stock_movements ' +
        "WHERE sale_item_id = ? AND type = 'sale' GROUP BY lot_id " +
        'ORDER BY lot_id IS NOT NULL, max(id) DESC',
    )
    .all(item.id) as { lot_id: number | null; qty: number; cost: number }[];
  const origins = sold.map((row): Origin => ({
    lotId: row.lot_id,
    qtyMilli: row.qty,
    costCents: row.cost,
  }));
  const lotless = origins.find((origin) => origin.lotId === null);
  const covers = lotless === undefined ? null : replayCovers(db, item.product_id);
  const returned = db
    .prepare('SELECT id, qty_milli FROM return_items WHERE sale_item_id = ? ORDER BY id')
    .all(item.id) as { id: number; qty_milli: number }[];
  for (const back of returned) {
    let missing = back.qty_milli;
    for (const direct of covers?.direct.get(back.id) ?? []) {
      const origin = origins.find((one) => one.lotId === direct.lotId);
      const taken = Math.min(direct.qtyMilli, origin?.qtyMilli ?? 0);
      if (origin !== undefined) takeFrom(origin, taken);
      missing -= taken;
    }
    takeInOrder(origins, missing);
  }
  if (covers !== null) forgetLost(covers, item.id, lotless?.qtyMilli ?? 0);
  return { origins, covers };
}

/**
 * Volta da parte vendida sem estoque:
 * - abate o que o produto ainda tem por lançar, pelo custo desta venda: cancelar deixa tudo como
 *   antes dela. Pode ser de outra venda e valer menos: aí leva só o que há, e quem zera a
 *   quantidade leva todo o custo, para não sobrar custo sem unidade;
 * - a que já foi acertada volta para o lote que a acertou, pelo custo com que saiu dele. A
 *   diferença para o custo da venda desfaz a do acerto (relatório de lucro);
 * - a que uma contagem zerou volta para a sobra dela ou, sem sobra, vira um lote, pelo custo da
 *   venda: devolver o que está na prateleira não é perda.
 */
function restockUncovered(
  db: Database,
  item: ItemRow,
  part: Share,
  covers: Covers,
  restock: Restock,
): void {
  const { lotless } = productLedger(db, item.product_id);
  const pendingQty = Math.max(0, -lotless.qtyMilli);
  const pendingCost = Math.max(0, -lotless.costCents);
  const abated = Math.min(part.qtyMilli, pendingQty);
  if (abated > 0) {
    const own = takeFrom(part, abated);
    restock.movements.push({
      lotId: null,
      qtyMilli: abated,
      costCents: abated === pendingQty ? pendingCost : Math.min(own, pendingCost),
    });
    abatePending(covers, item.id, abated);
  }
  for (const { by, qtyMilli } of takeCovered(covers, item.id, part.qtyMilli)) {
    if (by.lotId === null) continue;
    const own = takeFrom(part, qtyMilli);
    const out = by.settled ? covers.settled.get(by.lotId) : undefined;
    const costCents = out === undefined ? own : takeFrom(out, qtyMilli);
    restock.movements.push({ lotId: by.lotId, qtyMilli, costCents });
  }
  restock.newLot = part;
}

/**
 * Para onde voltam as unidades e quanto elas custaram na venda. Sem "Volta para o estoque",
 * não há movimentação: o custo delas é perda.
 */
function restockPlan(db: Database, item: ItemRow, qtyMilli: number, wanted: boolean): Restock {
  const { origins, covers } = originsLeft(db, item);
  const restock: Restock = {
    movements: [],
    newLot: { qtyMilli: 0, costCents: 0 },
    costCents: 0,
  };
  let missing = qtyMilli;
  for (const origin of origins) {
    const take = Math.min(missing, origin.qtyMilli);
    if (take === 0) continue;
    const costCents = takeFrom(origin, take);
    restock.costCents += costCents;
    missing -= take;
    if (!wanted) continue;
    if (origin.lotId !== null) {
      restock.movements.push({ lotId: origin.lotId, qtyMilli: take, costCents });
    } else if (covers !== null) {
      restockUncovered(db, item, { qtyMilli: take, costCents }, covers, restock);
    }
  }
  // A última devolução da linha fecha o custo dela; nunca passa do que resta.
  const costLeft = item.cost_cents - item.returned_cost;
  const last = qtyMilli === item.qty_milli - item.returned_qty;
  restock.costCents = last ? costLeft : Math.min(restock.costCents, costLeft);
  return restock;
}

/** Impressão digital do pedido: o mesmo identificador com outro conteúdo é recusado. */
function requestHash(
  saleId: number,
  kind: ReturnKind,
  request: ReturnRequest,
  lines: readonly ReturnLineInput[],
): string {
  return requestFingerprint({
    saleId,
    kind,
    reason: request.reason,
    note: request.note,
    restock: request.restock,
    refunds: request.refunds.map((refund) => [refund.method, refund.amountCents]),
    lines: lines.map((line) => [line.lineNo, line.qtyMilli]),
  });
}

function record(
  db: Database,
  saleId: number,
  kind: ReturnKind,
  choose: (rows: ItemRow[]) => { item: ItemRow; qtyMilli: number }[],
  request: ReturnRequest,
  hash: string,
  actor: Actor,
  now: Date,
  ip: string | null,
): Sale {
  const problem = reasonProblem(request.reason, request.note);
  if (problem !== null) throw new AppError('RETURN_REASON_INVALID', problem);
  const note = request.note?.trim() === '' ? null : (request.note?.trim() ?? null);
  const clientId = requestClientId(request.clientId, 'RETURN_REQUEST_INVALID');
  return inTransaction(db, () => {
    // Reenvio depois de a resposta se perder: devolve o que já foi gravado.
    if (clientId !== null) {
      const existing = db
        .prepare('SELECT sale_id, request_hash FROM returns WHERE client_id = ?')
        .get(clientId) as { sale_id: number; request_hash: string } | undefined;
      if (existing !== undefined) {
        if (existing.sale_id !== saleId || existing.request_hash !== hash) {
          throw reusedRequest(
            'RETURN_REQUEST_REUSED',
            'O pedido anterior já tinha sido gravado. Confira o que ainda falta.',
          );
        }
        const saved = getSale(db, saleId);
        if (saved === null) throw new Error('Venda devolvida não encontrada');
        return saved;
      }
    }
    const sale = db.prepare('SELECT id, status FROM sales WHERE id = ?').get(saleId) as
      { id: number; status: string } | undefined;
    if (sale === undefined) {
      throw new AppError('SALE_NOT_FOUND', 'Venda não encontrada.', { status: 404 });
    }
    if (sale.status === 'cancelled') {
      throw new AppError('SALE_ALREADY_CANCELLED', 'Esta venda já foi cancelada.', {
        status: 409,
      });
    }
    const { count } = db
      .prepare('SELECT count(*) AS count FROM returns WHERE sale_id = ?')
      .get(saleId) as { count: number };
    if (request.seenReturns !== undefined && request.seenReturns !== count) {
      throw new AppError(
        'SALE_CHANGED',
        'Esta venda teve outra devolução enquanto a janela estava aberta. Confira o que ainda ' +
          'falta e faça de novo.',
        { status: 409 },
      );
    }
    const session = requireOpenSession(db);
    const planned = choose(items(db, saleId)).map((chosen) => plan(chosen.item, chosen.qtyMilli));
    if (planned.length === 0) {
      throw new AppError('SALE_NOTHING_TO_RETURN', 'Tudo desta venda já foi devolvido.', {
        status: 409,
      });
    }
    const refundCents = sumCents(planned.map((line) => line.refundCents));
    const checked = checkRefunds(refundCents, request.refunds);
    if (!checked.ok) throw new AppError('RETURN_REFUND_INVALID', checked.message);
    const cash = checked.refunds.find((refund) => refund.method === 'cash')?.amountCents ?? 0;
    if (cash > cashSummary(db, session.id).expectedCashCents) {
      throw new AppError('RETURN_CASH_TOO_BIG', 'Não há tanto dinheiro na gaveta para devolver.', {
        status: 409,
      });
    }

    const at = now.toISOString();
    const returnId = Number(
      db
        .prepare(
          'INSERT INTO returns (sale_id, kind, reason, note, restock, cash_session_id, refund_cents, ' +
            'user_id, actor, at, client_id, request_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          saleId,
          kind,
          request.reason,
          note,
          request.restock ? 1 : 0,
          session.id,
          refundCents,
          actor.userId,
          actor.name,
          at,
          clientId,
          clientId === null ? null : hash,
        ).lastInsertRowid,
    );
    const insertItem = db.prepare(
      'INSERT INTO return_items (return_id, sale_item_id, qty_milli, restocked_qty_milli, ' +
        'refund_cents, cost_cents, restocked_cost_cents) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (const line of planned) {
      const { movements, newLot, costCents } = restockPlan(
        db,
        line.item,
        line.qtyMilli,
        request.restock,
      );
      if (newLot.qtyMilli > 0) {
        const productId = line.item.product_id;
        const lotId = createReturnedLot(db, productId, saleId, newLot, actor, at);
        movements.push({ lotId, ...newLot });
      }
      const itemId = Number(
        insertItem.run(
          returnId,
          line.item.id,
          line.qtyMilli,
          movements.reduce((sum, item) => sum + item.qtyMilli, 0),
          line.refundCents,
          costCents,
          sumCents(movements.map((item) => item.costCents)),
        ).lastInsertRowid,
      );
      for (const movement of movements) {
        insertMovement(
          db,
          {
            productId: line.item.product_id,
            lotId: movement.lotId,
            type: kind === 'cancellation' ? 'sale_reversal' : 'return',
            qtyMilli: movement.qtyMilli,
            costCents: movement.costCents,
            returnItemId: itemId,
          },
          actor,
          at,
        );
      }
    }
    const insertRefund = db.prepare(
      'INSERT INTO return_refunds (return_id, method, amount_cents) VALUES (?, ?, ?)',
    );
    for (const refund of checked.refunds) {
      insertRefund.run(returnId, refund.method, refund.amountCents);
    }
    if (kind === 'cancellation') {
      db.prepare(
        "UPDATE sales SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, " +
          'cancellation_id = ? WHERE id = ?',
      ).run(at, actor.name, returnId, saleId);
    }
    recordAudit(
      db,
      {
        actor,
        action: kind === 'cancellation' ? 'sale_cancelled' : 'sale_returned',
        entity: 'sale',
        entityId: saleId,
        details: {
          returnId,
          reason: request.reason,
          note,
          restock: request.restock,
          refundCents,
          refunds: checked.refunds,
          lines: planned.map((line) => ({ lineNo: line.item.line_no, qtyMilli: line.qtyMilli })),
        },
        ip,
      },
      now,
    );
    const updated = getSale(db, saleId);
    if (updated === null) throw new Error('Venda devolvida não encontrada');
    return updated;
  });
}

/** Cancela a venda inteira: devolve tudo o que ainda resta dela. */
export function cancelSale(
  db: Database,
  saleId: number,
  request: ReturnRequest,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): Sale {
  return record(
    db,
    saleId,
    'cancellation',
    (rows) =>
      rows
        .filter((row) => row.qty_milli > row.returned_qty)
        .map((row) => ({ item: row, qtyMilli: row.qty_milli - row.returned_qty })),
    request,
    requestHash(saleId, 'cancellation', request, []),
    actor,
    now,
    ip,
  );
}

/** Devolve parte da venda, por unidade, até o que resta de cada linha. */
export function returnItems(
  db: Database,
  saleId: number,
  request: ReturnRequest & { lines: ReturnLineInput[] },
  actor: Actor,
  now: Date,
  ip: string | null = null,
): Sale {
  return record(
    db,
    saleId,
    'return',
    (rows) => {
      if (request.lines.length === 0) {
        throw new AppError('RETURN_EMPTY', 'Escolha o que volta.');
      }
      const seen = new Set<number>();
      return request.lines.map((line) => {
        const row = rows.find((item) => item.line_no === line.lineNo);
        if (row === undefined || seen.has(line.lineNo)) {
          throw new AppError('RETURN_LINE_INVALID', `Linha ${String(line.lineNo)} inválida.`);
        }
        seen.add(line.lineNo);
        const remaining = row.qty_milli - row.returned_qty;
        // Só unidades inteiras: todo produto é vendido por unidade; a tela já pede
        // inteiro, e a API também.
        if (
          !Number.isSafeInteger(line.qtyMilli) ||
          line.qtyMilli <= 0 ||
          line.qtyMilli % MILLI_PER_UNIT !== 0
        ) {
          throw new AppError(
            'RETURN_QTY_INVALID',
            `Digite quantas unidades de ${row.description} voltam, em número inteiro.`,
          );
        }
        if (line.qtyMilli > remaining) {
          throw new AppError(
            'RETURN_QTY_TOO_BIG',
            `De ${row.description}, só dá para devolver ${formatQuantity(remaining)}.`,
          );
        }
        return { item: row, qtyMilli: line.qtyMilli };
      });
    },
    request,
    requestHash(saleId, 'return', request, request.lines),
    actor,
    now,
    ip,
  );
}
