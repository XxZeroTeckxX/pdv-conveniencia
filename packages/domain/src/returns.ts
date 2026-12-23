// Cancelamento e devolução. Cancelamento é a venda inteira;
// devolução é parte dela, por unidade (de um fardo de 12, dá para devolver 6). O valor
// devolvido sai proporcional ao que resta da linha, sem centavo perdido: a última devolução
// de uma linha leva o resto exato. O reembolso pode ser em mais de uma forma.
import { sumCents, type Cents } from './money.ts';
import { PAYMENT_METHODS, type PaymentMethod } from './payments.ts';
import type { QtyMilli } from './quantity.ts';
import { proportionalCost } from './stock.ts';

export const RETURN_KINDS = ['cancellation', 'return'] as const;
export type ReturnKind = (typeof RETURN_KINDS)[number];

/** Motivos. "Outro" exige observação. */
export const RETURN_REASONS = [
  'customer_gave_up',
  'defective',
  'expired',
  'wrong_entry',
  'other',
] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

export const RETURN_REASON_LABELS: Readonly<Record<ReturnReason, string>> = {
  customer_gave_up: 'Cliente desistiu',
  defective: 'Produto com defeito',
  expired: 'Produto vencido',
  wrong_entry: 'Venda feita errada',
  other: 'Outro',
};

export const RETURN_NOTE_MAX_LENGTH = 200;

/** Motivo e observação válidos? Devolve a mensagem do problema, ou `null`. */
export function reasonProblem(reason: string, note: string | null): string | null {
  if (!(RETURN_REASONS as readonly string[]).includes(reason)) return 'Escolha o motivo.';
  const text = note?.trim() ?? '';
  if (text.length > RETURN_NOTE_MAX_LENGTH) {
    return `A observação passa de ${String(RETURN_NOTE_MAX_LENGTH)} caracteres.`;
  }
  if (reason === 'other' && text === '') return 'Com o motivo "Outro", escreva qual é.';
  return null;
}

/** O que resta de uma linha vendida, depois das devoluções anteriores. */
export interface LineRemaining {
  qtyMilli: QtyMilli;
  netCents: Cents;
}

/** Valor de devolver `qtyMilli` do que resta da linha (proporcional). */
export function refundShare(remaining: LineRemaining, qtyMilli: QtyMilli): Cents {
  if (qtyMilli <= 0 || qtyMilli > remaining.qtyMilli) {
    throw new RangeError('Quantidade a devolver maior que a que resta da linha');
  }
  return proportionalCost(remaining.netCents, remaining.qtyMilli, qtyMilli);
}

export interface RefundInput {
  method: PaymentMethod;
  amountCents: Cents;
}

/**
 * Reembolso sugerido.
 * - Cancelamento: igual ao pagamento da venda, forma por forma, descontando o que já foi
 *   devolvido em cada uma; o que sobrar vai para o dinheiro.
 * - Devolução de parte: tudo na forma principal da venda (a de maior valor).
 */
export function suggestRefunds(
  kind: ReturnKind,
  totalCents: Cents,
  payments: readonly RefundInput[],
  alreadyRefunded: Readonly<Partial<Record<PaymentMethod, Cents>>> = {},
): RefundInput[] {
  if (totalCents <= 0) return [];
  // Devolução de parte: a forma principal da venda primeiro; cancelamento: na ordem do
  // pagamento. Em qualquer caso, cada forma só até o que ainda há nela (pago − já devolvido),
  // e o resto vai para o dinheiro (A devolução punha tudo na forma principal, até mais
  // do que tinha entrado nela).
  const order =
    kind === 'return' ? [...payments].sort((a, b) => b.amountCents - a.amountCents) : payments;
  const result: RefundInput[] = [];
  let missing = totalCents;
  for (const payment of order) {
    if (missing === 0) break;
    const available = Math.max(0, payment.amountCents - (alreadyRefunded[payment.method] ?? 0));
    const take = Math.min(available, missing);
    if (take > 0) {
      const current = result.find((item) => item.method === payment.method);
      if (current === undefined) result.push({ method: payment.method, amountCents: take });
      else current.amountCents += take;
      missing -= take;
    }
  }
  if (missing > 0) {
    const cash = result.find((item) => item.method === 'cash');
    if (cash === undefined) result.push({ method: 'cash', amountCents: missing });
    else cash.amountCents += missing;
  }
  return result;
}

/**
 * Confere o reembolso: formas válidas e sem repetir, valores inteiros e não negativos, e a
 * soma igual ao valor devolvido. Devolve as formas com valor (sem as zeradas) ou o problema.
 */
export function checkRefunds(
  totalCents: Cents,
  refunds: readonly RefundInput[],
): { ok: true; refunds: RefundInput[] } | { ok: false; message: string } {
  const seen = new Set<string>();
  for (const refund of refunds) {
    if (!(PAYMENT_METHODS as readonly string[]).includes(refund.method)) {
      return { ok: false, message: 'Forma de devolver o dinheiro inválida.' };
    }
    if (seen.has(refund.method)) {
      return { ok: false, message: 'A mesma forma de devolver aparece duas vezes.' };
    }
    seen.add(refund.method);
    if (!Number.isSafeInteger(refund.amountCents) || refund.amountCents < 0) {
      return { ok: false, message: 'Valor a devolver inválido.' };
    }
  }
  const total = sumCents(refunds.map((refund) => refund.amountCents));
  if (total !== totalCents) {
    return {
      ok: false,
      message: 'Os valores precisam somar o que vai ser devolvido.',
    };
  }
  return { ok: true, refunds: refunds.filter((refund) => refund.amountCents > 0) };
}
