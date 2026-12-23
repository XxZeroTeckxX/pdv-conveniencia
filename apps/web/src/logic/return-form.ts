// Formulário de cancelamento e devolução: o que resta de cada linha, o valor
// que volta (com as mesmas contas do servidor) e o reembolso sugerido em cada forma.
import {
  checkRefunds,
  formatBRL,
  formatQuantity,
  MILLI_PER_UNIT,
  parseBRL,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  refundShare,
  suggestRefunds,
  sumCents,
  type PaymentMethod,
  type RefundInput,
  type ReturnKind,
} from '@pdv/domain';
import type { CashStatus, Sale, SaleItem, SaleReturn } from '../api/types.ts';

/** O que ainda resta da linha, depois das devoluções anteriores. */
export function remainingOf(item: SaleItem): {
  qtyMilli: number;
  netCents: number;
} {
  return {
    qtyMilli: item.qtyMilli - item.returnedQtyMilli,
    netCents: item.netCents - item.refundedCents,
  };
}

/** A venda ainda tem algo para devolver? */
export function canReturn(sale: Sale): boolean {
  return sale.status === 'completed' && sale.items.some((item) => remainingOf(item).qtyMilli > 0);
}

/** Vendido em embalagem (fardo): a devolução é por unidade, e a tela precisa dizer isso. */
export function isPack(item: Pick<SaleItem, 'factorMilli'>): boolean {
  return item.factorMilli !== MILLI_PER_UNIT;
}

/** "2 × Coca-Cola Lata"; do fardo, "1 unidade de Cerveja (Fardo 12)". */
function returnedText(item: SaleItem | undefined, qtyMilli: number): string {
  const quantity = formatQuantity(qtyMilli);
  const name = item?.description ?? '?';
  if (item === undefined || !isPack(item)) return `${quantity} × ${name}`;
  return `${quantity} ${qtyMilli === MILLI_PER_UNIT ? 'unidade' : 'unidades'} de ${name}`;
}

/** Tudo o que voltou numa devolução: "2 × Coca-Cola Lata, 1 × Pão". */
export function returnedItems(sale: Sale, back: SaleReturn): string {
  return back.items
    .map((line) =>
      returnedText(
        sale.items.find((item) => item.lineNo === line.lineNo),
        line.qtyMilli,
      ),
    )
    .join(', ');
}

/**
 * Para onde foi o que voltou. O servidor diz quanto entrou mesmo no estoque: a tela repetia o
 * que a pessoa marcou, e o que não entrou virava perda sem aviso.
 */
export function restockText(back: Pick<SaleReturn, 'restock' | 'items'>): string {
  if (!back.restock) return 'não voltou para o estoque (perda)';
  const total = back.items.reduce((sum, line) => sum + line.qtyMilli, 0);
  const restocked = back.items.reduce((sum, line) => sum + line.restockedQtyMilli, 0);
  if (restocked === total) return 'voltou para o estoque';
  const lost = formatQuantity(total - restocked);
  return (
    `${restocked === 0 ? 'não voltou' : `${lost} não ${lost === '1' ? 'voltou' : 'voltaram'}`} ` +
    'para o estoque (perda): se está na prateleira, use Corrigir quantidade no produto'
  );
}

const METHOD_PHRASES: Readonly<Record<PaymentMethod, string>> = {
  cash: 'em dinheiro',
  pix: 'no Pix',
  debit: 'no débito',
  credit: 'no crédito',
};

/** "Devolução feita. Devolva ao cliente R$ 5,74 em dinheiro e R$ 15,05 no Pix." */
export function returnDoneText(back: Pick<SaleReturn, 'kind' | 'refunds'>): string {
  const done = back.kind === 'cancellation' ? 'Venda cancelada.' : 'Devolução feita.';
  if (back.refunds.length === 0) return done;
  const parts = back.refunds.map(
    (refund) => `${formatBRL(refund.amountCents)} ${METHOD_PHRASES[refund.method]}`,
  );
  const last = parts.pop() ?? '';
  const refunds = parts.length === 0 ? last : `${parts.join(', ')} e ${last}`;
  return `${done} Devolva ao cliente ${refunds}.`;
}

/** Um pedido de devolução sem resposta, ou recusado porque a venda da tela estava velha. */
export interface ReturnAttempt {
  clientId: string;
  /** O que o servidor disse, se recusou. */
  refusal: string | null;
}

/**
 * Depois de carregar a venda de novo: o pedido entrou ou não? A página mostrava a venda
 * intacta, e quem fazia de novo devolvia duas vezes.
 */
export function attemptNotice(sale: Sale, attempt: ReturnAttempt): { ok: boolean; text: string } {
  const back = sale.returns.find((item) => item.clientId === attempt.clientId);
  if (back === undefined) {
    return { ok: false, text: attempt.refusal ?? 'Nada foi gravado. Se precisar, faça de novo.' };
  }
  // Recusado e gravado: a resposta do primeiro se perdeu, e a pessoa mudou algo e reenviou.
  const first = attempt.refusal === null ? '' : 'Valeu o que foi pedido primeiro. ';
  return { ok: true, text: `${first}${returnDoneText(back)}` };
}

/** Unidades digitadas → milésimos; vazio = 0; `null` se não for inteiro ou passar do que resta. */
export function parseUnits(text: string, maxMilli: number): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  if (!/^\d+$/.test(trimmed)) return null;
  const milli = Number(trimmed) * MILLI_PER_UNIT;
  return milli <= maxMilli ? milli : null;
}

/** O que há de errado com a quantidade digitada numa linha; `null` se está certa. */
export function unitsProblem(item: SaleItem, text: string): string | null {
  const max = remainingOf(item).qtyMilli;
  if (parseUnits(text, max) !== null) return null;
  return /^\d+$/.test(text.trim())
    ? `De ${item.description}, só dá para devolver ${formatQuantity(max)}.`
    : `Não entendi "${text.trim()}" em ${item.description}. Digite um número inteiro.`;
}

/** As quantidades digitadas que valem: número da linha → milésimos. */
export function chosenUnits(
  sale: Sale,
  units: Readonly<Record<number, string>>,
): Map<number, number> {
  const chosen = new Map<number, number>();
  for (const item of sale.items) {
    const qtyMilli = parseUnits(units[item.lineNo] ?? '', remainingOf(item).qtyMilli);
    if (qtyMilli !== null && qtyMilli > 0) chosen.set(item.lineNo, qtyMilli);
  }
  return chosen;
}

export interface ChosenLine {
  lineNo: number;
  qtyMilli: number;
  refundCents: number;
}

/** Valor que volta de cada linha escolhida e o total. */
export function returnValue(
  sale: Sale,
  chosen: ReadonlyMap<number, number>,
): { lines: ChosenLine[]; totalCents: number } {
  const lines: ChosenLine[] = [];
  for (const item of sale.items) {
    const qtyMilli = chosen.get(item.lineNo) ?? 0;
    if (qtyMilli <= 0) continue;
    lines.push({
      lineNo: item.lineNo,
      qtyMilli,
      refundCents: refundShare(remainingOf(item), qtyMilli),
    });
  }
  return { lines, totalCents: sumCents(lines.map((line) => line.refundCents)) };
}

/** No cancelamento, volta tudo o que resta: o valor é o que resta de cada linha. */
export function cancelValue(sale: Sale): number {
  return sumCents(sale.items.map((item) => remainingOf(item).netCents));
}

function refundedByMethod(sale: Sale): Partial<Record<PaymentMethod, number>> {
  const result: Partial<Record<PaymentMethod, number>> = {};
  for (const back of sale.returns) {
    for (const refund of back.refunds) {
      result[refund.method] = (result[refund.method] ?? 0) + refund.amountCents;
    }
  }
  return result;
}

/** Reembolso sugerido: no cancelamento, igual ao pagamento; na devolução, a forma principal. */
export function suggestedRefunds(sale: Sale, kind: ReturnKind, totalCents: number): RefundInput[] {
  return suggestRefunds(
    kind,
    totalCents,
    sale.payments.map((payment) => ({ method: payment.method, amountCents: payment.amountCents })),
    refundedByMethod(sale),
  );
}

export type RefundFields = Record<PaymentMethod, string>;

/** Os campos do reembolso preenchidos com a sugestão ("12,50"; vazio onde não há). */
export function refundFields(refunds: readonly RefundInput[]): RefundFields {
  const fields = Object.fromEntries(PAYMENT_METHODS.map((method) => [method, ''])) as RefundFields;
  for (const refund of refunds) {
    const reais = Math.floor(refund.amountCents / 100);
    const cents = String(refund.amountCents % 100).padStart(2, '0');
    fields[refund.method] = `${String(reais)},${cents}`;
  }
  return fields;
}

/** A forma que a pessoa escolheu ao mexer nos valores, se for uma só. */
export function chosenMethod(fields: RefundFields): PaymentMethod | null {
  const filled = PAYMENT_METHODS.filter((method) => fields[method].trim() !== '');
  return filled.length === 1 ? (filled[0] ?? null) : null;
}

/**
 * O valor mudou (outra quantidade): os valores de antes já não fecham. Tudo vai para a forma
 * que a pessoa escolheu; sem escolha, vale a sugestão. `chosen` sai do que foi digitado, e não
 * dos campos: a sugestão da primeira linha contava como escolha, e na segunda a tela mandava
 * devolver no cartão mais do que ele tinha pago.
 */
export function refundsForTotal(
  sale: Sale,
  kind: ReturnKind,
  totalCents: number,
  chosen: PaymentMethod | null,
): RefundFields {
  return refundFields(
    chosen !== null && totalCents > 0
      ? [{ method: chosen, amountCents: totalCents }]
      : suggestedRefunds(sale, kind, totalCents),
  );
}

/** Campos digitados → reembolso conferido (soma igual ao valor que volta). */
export function parseRefundFields(
  fields: RefundFields,
  totalCents: number,
): { ok: true; refunds: RefundInput[] } | { ok: false; error: string } {
  const refunds: RefundInput[] = [];
  for (const method of PAYMENT_METHODS) {
    const text = fields[method].trim();
    if (text === '') continue;
    const cents = parseBRL(text);
    if (cents === null) {
      const label = PAYMENT_METHOD_LABELS[method];
      return { ok: false, error: `Não entendi o valor "${text}" em ${label}. Ex.: 12,50.` };
    }
    refunds.push({ method, amountCents: cents });
  }
  const typed = sumCents(refunds.map((refund) => refund.amountCents));
  if (typed !== totalCents) {
    const gap = formatBRL(Math.abs(totalCents - typed));
    return {
      ok: false,
      error:
        `Os valores somam ${formatBRL(typed)}, e é preciso devolver ${formatBRL(totalCents)}: ` +
        `${typed < totalCents ? 'faltam' : 'sobram'} ${gap}.`,
    };
  }
  const checked = checkRefunds(totalCents, refunds);
  return checked.ok ? checked : { ok: false, error: checked.message };
}

/**
 * Data em que "Procurar venda" abre: a do caixa aberto, onde estão as vendas de agora,
 * ou o dia de hoje da loja. Antes, era a do calendário: às 00:30 a tela abria vazia.
 */
export function salesDefaultDate(status: CashStatus): string {
  return status.open?.businessDate ?? status.today;
}
