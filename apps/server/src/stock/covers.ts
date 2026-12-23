// O que cobriu cada unidade vendida sem estar no estoque: o lote que a acertou, ou a
// contagem que zerou o que faltava. Não fica gravado: sai dos movimentos do produto, refeitos
// na ordem, e quem foi vendido primeiro é coberto primeiro. Só a devolução precisa disso.
import { proportionalCost } from '@pdv/domain';
import type { Database } from '../db/connection.ts';

type Cover =
  /** O lote que acertou a venda (entrada ou contagem). */
  | { settled: true; lotId: number }
  /** A contagem só zerou o que faltava; o lote é o da sobra dela, se houve. */
  | { settled: false; lotId: number | null };

/** Unidades de uma linha de venda que saíram sem estar no estoque. */
interface Piece {
  saleItemId: number;
  /** A baixa da venda: diz a ordem em que as unidades saíram. */
  movementId: number;
  qtyMilli: number;
}

export interface CoveredPiece extends Piece {
  by: Cover;
}

export interface Covers {
  /** Ainda por lançar, na ordem das vendas. */
  pending: Piece[];
  covered: CoveredPiece[];
  /** O que saiu de cada lote para acertar vendas e ainda não voltou. */
  settled: Map<number, { qtyMilli: number; costCents: number }>;
  /** Por item devolvido, o que voltou para lotes de onde a própria linha saiu. */
  direct: Map<number, { lotId: number; qtyMilli: number }[]>;
}

interface Row {
  id: number;
  type: string;
  lot_id: number | null;
  qty_milli: number;
  cost_cents: number;
  sale_item_id: number | null;
  return_item_id: number | null;
  /** A linha da venda devolvida. */
  returned_from: number | null;
  /** Do par do acerto, o lado do lote. */
  settled_lot: number | null;
  settled_cost: number | null;
  /** O lote da sobra da contagem que zerou o que faltava. */
  surplus_lot: number | null;
  /** O lote para onde voltou nasceu de uma devolução. */
  own_lot: 0 | 1;
}

/** Tira unidades dos pedaços que servem, em ordem, e devolve o que tirou. */
function take<P extends Piece>(pieces: P[], qtyMilli: number, fits: (piece: P) => boolean): P[] {
  const taken: P[] = [];
  let missing = qtyMilli;
  for (const piece of pieces) {
    if (missing === 0) break;
    const part = fits(piece) ? Math.min(missing, piece.qtyMilli) : 0;
    if (part === 0) continue;
    piece.qtyMilli -= part;
    missing -= part;
    taken.push({ ...piece, qtyMilli: part });
  }
  while (pieces[0]?.qtyMilli === 0) pieces.shift();
  return taken;
}

const quantity = (pieces: readonly Piece[]): number =>
  pieces.reduce((sum, piece) => sum + piece.qtyMilli, 0);

function cover(covers: Covers, qtyMilli: number, by: Cover): void {
  for (const piece of take(covers.pending, qtyMilli, () => true)) {
    covers.covered.push({ ...piece, by });
  }
}

/** A entrada que acertou foi desfeita: as unidades voltam a faltar, na ordem de antes. */
function uncover(covers: Covers, qtyMilli: number, lotId: number): void {
  covers.pending.push(
    ...take(covers.covered, qtyMilli, ({ by }) => by.settled && by.lotId === lotId),
  );
  covers.pending.sort((a, b) => a.movementId - b.movementId);
}

/**
 * Unidades da linha voltaram e abateram o que o produto ainda tinha por lançar. Se faltava de
 * outra venda, é ela que fica com o que tinha coberto estas.
 */
export function abatePending(covers: Covers, saleItemId: number, qtyMilli: number): void {
  const own = quantity(take(covers.pending, qtyMilli, (piece) => piece.saleItemId === saleItemId));
  for (const piece of takeCovered(covers, saleItemId, qtyMilli - own)) {
    cover(covers, piece.qtyMilli, piece.by);
  }
}

/** Tira unidades da linha que já tinham sido cobertas, na ordem, e diz pelo quê. */
export function takeCovered(covers: Covers, saleItemId: number, qtyMilli: number): CoveredPiece[] {
  return take(covers.covered, qtyMilli, (piece) => piece.saleItemId === saleItemId);
}

/** Unidades da linha que foram devolvidas e não voltaram ao estoque: não voltam mais. */
export function forgetLost(covers: Covers, saleItemId: number, leftMilli: number): void {
  const mine = (piece: Piece): boolean => piece.saleItemId === saleItemId;
  const lost =
    quantity(covers.covered.filter(mine)) + quantity(covers.pending.filter(mine)) - leftMilli;
  if (lost <= 0) return;
  take(covers.pending, lost - quantity(takeCovered(covers, saleItemId, lost)), mine);
}

/** Uma devolução que voltou para um lote: o que tinha coberto a linha, ou o de onde ela saiu. */
function returnToLot(covers: Covers, row: Row & { lot_id: number }): void {
  const back = quantity(
    take(
      covers.covered,
      row.qty_milli,
      ({ saleItemId, by }) =>
        saleItemId === row.returned_from &&
        (by.lotId === row.lot_id || (by.lotId === null && row.own_lot === 1)),
    ),
  );
  const out = covers.settled.get(row.lot_id);
  if (back > 0 && out !== undefined) {
    out.qtyMilli = Math.max(0, out.qtyMilli - back);
    out.costCents = Math.max(
      0,
      out.costCents - proportionalCost(row.cost_cents, row.qty_milli, back),
    );
  }
  if (back === row.qty_milli || row.return_item_id === null) return;
  const direct = covers.direct.get(row.return_item_id) ?? [];
  direct.push({ lotId: row.lot_id, qtyMilli: row.qty_milli - back });
  covers.direct.set(row.return_item_id, direct);
}

/**
 * Refaz, na ordem, o que cobriu cada unidade do produto vendida sem estoque.
 *
 * O acerto é gravado aos pares: a saída do lote e, logo depois, a entrada no saldo sem lote. As
 * poucas devoluções vêm primeiro (`CROSS JOIN`): o contrário passaria por todas as vendas.
 */
export function replayCovers(db: Database, productId: number): Covers {
  const rows = db
    .prepare(
      'SELECT m.id, m.type, m.lot_id, m.qty_milli, m.cost_cents, m.sale_item_id, m.return_item_id, ' +
        'r.sale_item_id AS returned_from, s.lot_id AS settled_lot, s.cost_cents AS settled_cost, ' +
        'x.lot_id AS surplus_lot, 0 AS own_lot FROM stock_movements m ' +
        'LEFT JOIN return_items r ON r.id = m.return_item_id ' +
        "LEFT JOIN stock_movements s ON m.type = 'settlement' AND s.id = m.id - 1 " +
        "LEFT JOIN stock_movements x ON m.type = 'adjustment' AND x.type = 'adjustment' " +
        'AND x.adjustment_id = m.adjustment_id AND x.lot_id IS NOT NULL AND x.qty_milli > 0 ' +
        'WHERE m.product_id = ? AND m.lot_id IS NULL UNION ALL ' +
        'SELECT m.id, m.type, m.lot_id, m.qty_milli, m.cost_cents, NULL, r.id, r.sale_item_id, ' +
        "NULL, NULL, NULL, coalesce(a.kind = 'return', 0) FROM return_items r " +
        'CROSS JOIN sale_items i ON i.id = r.sale_item_id AND i.product_id = ? ' +
        'JOIN stock_movements m ON m.return_item_id = r.id AND m.lot_id IS NOT NULL ' +
        'JOIN stock_lots l ON l.id = m.lot_id ' +
        'LEFT JOIN stock_adjustments a ON a.id = l.adjustment_id ORDER BY 1',
    )
    .all(productId, productId) as unknown as Row[];
  const covers: Covers = { pending: [], covered: [], settled: new Map(), direct: new Map() };
  for (const row of rows) {
    const { lot_id: lotId, settled_lot: settledLot } = row;
    const qtyMilli = Math.abs(row.qty_milli);
    if (lotId !== null) {
      returnToLot(covers, { ...row, lot_id: lotId });
    } else if (row.sale_item_id !== null) {
      covers.pending.push({ saleItemId: row.sale_item_id, movementId: row.id, qtyMilli });
    } else if (row.returned_from !== null) {
      abatePending(covers, row.returned_from, qtyMilli);
    } else if (row.type === 'settlement' && settledLot !== null) {
      const out = covers.settled.get(settledLot) ?? { qtyMilli: 0, costCents: 0 };
      covers.settled.set(settledLot, {
        qtyMilli: out.qtyMilli + row.qty_milli,
        costCents: out.costCents - (row.settled_cost ?? 0),
      });
      if (row.qty_milli > 0) cover(covers, qtyMilli, { settled: true, lotId: settledLot });
      else uncover(covers, qtyMilli, settledLot);
    } else {
      cover(covers, qtyMilli, { settled: false, lotId: row.surplus_lot });
    }
  }
  return covers;
}
