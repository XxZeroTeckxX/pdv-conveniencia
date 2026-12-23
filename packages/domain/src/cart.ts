// Carrinho e pagamento da venda. O caixa calcula
// na hora com estas funções, e o servidor confere com as mesmas na finalização. Dinheiro
// sempre em centavos.
import { assertSafeInteger, divideRoundHalfUp, multiplySafe } from './integers.ts';
import { sumCents, type Cents } from './money.ts';
import { PAYMENT_METHODS, type PaymentMethod } from './payments.ts';

/** Linhas numa venda. */
export const MAX_SALE_LINES = 200;
/** Embalagens numa linha (unidades ou fardos do mesmo código). */
export const MAX_LINE_PACKS = 9999;
const TOO_MANY_PACKS = 'Cabem até 9.999 de cada produto numa venda.';
/** Quantidade digitada antes do código: `3*789…`. */
export const MAX_SCAN_QTY = 999;
/** Pagamentos numa venda. */
export const MAX_SALE_PAYMENTS = 10;

// ---------------------------------------------------------------------------------------
// Carrinho

export interface CartLine {
  productId: number;
  /** O código lido (unidade, fardo ou código interno); vazio = vendido pela busca, por unidade. */
  code: string | null;
  /** Unidades do produto em cada embalagem, em milésimos (unidade = 1000, fardo 12 = 12000). */
  factorMilli: number;
  /** O que aparece no carrinho e no comprovante. */
  description: string;
  /** Preço de cada embalagem, em centavos. */
  unitPriceCents: Cents;
  /** Quantas embalagens. */
  packs: number;
}

/** Preço da linha: preço da embalagem × quantidade. */
export function lineTotalCents(line: Pick<CartLine, 'unitPriceCents' | 'packs'>): Cents {
  return multiplySafe(line.unitPriceCents, line.packs);
}

export function cartTotalCents(lines: readonly CartLine[]): Cents {
  return sumCents(lines.map(lineTotalCents));
}

/** Unidades do produto que a linha tira do estoque, em milésimos. */
export function lineQtyMilli(line: Pick<CartLine, 'factorMilli' | 'packs'>): number {
  return multiplySafe(line.factorMilli, line.packs);
}

/**
 * Põe no carrinho. O mesmo produto pelo mesmo código soma na linha que já existe (limite
 * de 9999 embalagens); senão, entra uma linha nova no fim. Devolve o carrinho novo e o
 * índice da linha mexida.
 */
export function addToCart(
  lines: readonly CartLine[],
  item: Omit<CartLine, 'packs'>,
  packs: number,
): { lines: CartLine[]; index: number } {
  assertSafeInteger(packs, 'Quantidade');
  if (packs < 1) throw new RangeError('Quantidade precisa ser maior que zero');
  const index = lines.findIndex(
    (line) => line.productId === item.productId && line.code === item.code,
  );
  if (index === -1) {
    if (lines.length >= MAX_SALE_LINES) {
      throw new RangeError(
        `Cabem até ${String(MAX_SALE_LINES)} produtos numa venda. Conclua esta e comece outra.`,
      );
    }
    if (packs > MAX_LINE_PACKS) throw new RangeError(TOO_MANY_PACKS);
    return { lines: [...lines, { ...item, packs }], index: lines.length };
  }
  const current = lines[index];
  if (current === undefined) throw new RangeError('Linha inexistente');
  const total = current.packs + packs;
  if (total > MAX_LINE_PACKS) throw new RangeError(TOO_MANY_PACKS);
  const next = [...lines];
  next[index] = { ...current, packs: total };
  return { lines: next, index };
}

export function removeLine(lines: readonly CartLine[], index: number): CartLine[] {
  return lines.filter((_, position) => position !== index);
}

// ---------------------------------------------------------------------------------------
// Pagamento: troco só do dinheiro; Pix e cartão não passam do total.

export interface PaymentInput {
  method: PaymentMethod;
  /** No dinheiro, o valor entregue (pode ser maior que o que falta: vira troco). */
  amountCents: Cents;
}

export interface SettledPayment {
  method: PaymentMethod;
  /** O que fica na venda: no dinheiro, o entregue menos o troco. */
  amountCents: Cents;
  /** O que a pessoa entregou (igual ao valor fora do dinheiro). */
  tenderedCents: Cents;
  changeCents: Cents;
}

export interface PaymentStatus {
  paidCents: Cents;
  /** Quanto falta pagar (zero se já cobriu). */
  remainingCents: Cents;
  changeCents: Cents;
  /** Pix e cartão somam mais que o total: não pode. */
  nonCashExceeds: boolean;
}

/**
 * Maior valor de um pagamento: R$ 100.000,00, o mesmo limite da sangria e do suprimento
 *. Um código de barras digitado no valor (R$ 7,8 trilhões) ficava gravado na venda e
 * no resumo do caixa.
 */
export const MAX_PAYMENT_CENTS = 10_000_000;

/** Situação dos pagamentos enquanto a pessoa digita. */
export function paymentStatus(totalCents: Cents, payments: readonly PaymentInput[]): PaymentStatus {
  const paid = sumCents(payments.map((payment) => payment.amountCents));
  const nonCash = sumCents(
    payments.filter((payment) => payment.method !== 'cash').map((payment) => payment.amountCents),
  );
  return {
    paidCents: paid,
    remainingCents: Math.max(0, totalCents - paid),
    changeCents: Math.max(0, paid - totalCents),
    nonCashExceeds: nonCash > totalCents,
  };
}

export type Settlement =
  | { ok: true; payments: SettledPayment[]; changeCents: Cents }
  | {
      ok: false;
      code: 'PAYMENT_INVALID' | 'PAYMENT_NOT_ENOUGH' | 'PAYMENT_NON_CASH_EXCEEDS';
      message: string;
    };

/**
 * Fecha os pagamentos de uma venda: soma ≥ total, Pix e cartão ≤ total, e o troco sai do
 * dinheiro (do último pagamento em dinheiro para o primeiro).
 */
export function settlePayments(totalCents: Cents, payments: readonly PaymentInput[]): Settlement {
  if (payments.length === 0 || payments.length > MAX_SALE_PAYMENTS) {
    return { ok: false, code: 'PAYMENT_INVALID', message: 'Informe como a venda foi paga.' };
  }
  for (const payment of payments) {
    if (
      !(PAYMENT_METHODS as readonly string[]).includes(payment.method) ||
      !Number.isSafeInteger(payment.amountCents) ||
      payment.amountCents <= 0
    ) {
      return { ok: false, code: 'PAYMENT_INVALID', message: 'Pagamento inválido.' };
    }
    if (payment.amountCents > MAX_PAYMENT_CENTS) {
      return {
        ok: false,
        code: 'PAYMENT_INVALID',
        message: 'Valor de pagamento acima do limite (R$ 100.000,00): confira o valor digitado.',
      };
    }
  }
  const status = paymentStatus(totalCents, payments);
  if (status.nonCashExceeds) {
    return {
      ok: false,
      code: 'PAYMENT_NON_CASH_EXCEEDS',
      message: 'Pix e cartão não podem passar do total da venda (troco só em dinheiro).',
    };
  }
  if (status.remainingCents > 0) {
    return {
      ok: false,
      code: 'PAYMENT_NOT_ENOUGH',
      message: 'Os pagamentos não cobrem o total da venda.',
    };
  }
  let change = status.changeCents;
  const settled: SettledPayment[] = payments.map((payment) => ({
    method: payment.method,
    amountCents: payment.amountCents,
    tenderedCents: payment.amountCents,
    changeCents: 0,
  }));
  for (let index = settled.length - 1; index >= 0 && change > 0; index -= 1) {
    const payment = settled[index];
    if (payment?.method !== 'cash') continue;
    const fromThis = Math.min(change, payment.tenderedCents);
    payment.changeCents = fromThis;
    payment.amountCents = payment.tenderedCents - fromThis;
    change -= fromThis;
  }
  // Dinheiro devolvido inteiro como troco não entrou na venda: sai da lista.
  const kept = settled.filter((payment) => payment.amountCents > 0);
  return {
    ok: true,
    payments: kept,
    changeCents: sumCents(kept.map((payment) => payment.changeCents)),
  };
}

/** Taxa da forma de pagamento sobre o valor que fica na venda, arredondada. */
export function paymentFeeCents(amountCents: Cents, feeBps: number): Cents {
  return divideRoundHalfUp(multiplySafe(amountCents, feeBps), 10_000);
}
