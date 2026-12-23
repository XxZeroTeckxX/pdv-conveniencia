// Estado da tela de venda: linhas do carrinho a partir do catálogo, preços
// atualizados pela conferência do servidor, pagamentos pelas teclas F6 a F9 e o carrinho
// guardado no app (uma recarga da página não perde a venda em andamento). Os combos saem
// do mesmo motor do servidor, na hora, sem esperar a rede.
import {
  applyPromotions,
  cartTotalCents,
  formatBRL,
  formatQuantity,
  lineQtyMilli,
  MILLI_PER_UNIT,
  PAYMENT_METHOD_LABELS,
  paymentStatus,
  saleDescription,
  type CartLine,
  type PaymentInput,
  type PaymentMethod,
  type Promotion,
  type PromotionResult,
} from '@pdv/domain';
import type { CatalogIndex, CatalogProduct, CodeMatch } from './catalog.ts';
import { newClientId, type SaleLineRequest } from './pending-sale.ts';
import type { CheckedLine } from '../api/types.ts';
import { count } from './text.ts';

/** Teclas das formas de pagamento. F5 fica de fora: recarrega. */
export const PAYMENT_KEYS: Readonly<Record<string, PaymentMethod>> = {
  F6: 'cash',
  F7: 'pix',
  F8: 'debit',
  F9: 'credit',
};

export const PAYMENT_KEY_OF: Readonly<Record<PaymentMethod, string>> = {
  cash: 'F6',
  pix: 'F7',
  debit: 'F8',
  credit: 'F9',
};

/** A mesma linha do carrinho: o mesmo produto, pelo mesmo código. */
export function lineKey(line: Pick<CartLine, 'productId' | 'code'>): string {
  return `${String(line.productId)}-${line.code ?? ''}`;
}

/** Linha pelo código lido (unidade, fardo ou código interno). */
export function lineFromMatch(match: CodeMatch): Omit<CartLine, 'packs'> {
  return {
    productId: match.product.id,
    code: match.code.code,
    factorMilli: match.code.factorMilli,
    description: saleDescription(match.product.name, match.code.label, match.code.factorMilli),
    unitPriceCents: match.code.priceCents,
  };
}

/** Linha pela busca por nome: uma unidade, sem código. */
export function lineFromProduct(product: CatalogProduct): Omit<CartLine, 'packs'> {
  return {
    productId: product.id,
    code: null,
    factorMilli: 1000,
    description: product.name,
    unitPriceCents: product.priceCents,
  };
}

/**
 * As linhas com o nome e o tamanho que o cadastro tem agora: o fardo consertado no meio da venda
 * ficava como uma lata só, a R$ 48,00. O preço não: a conferência o troca, com aviso.
 */
export function refreshLines(
  lines: CartLine[],
  catalog: Pick<CatalogIndex, 'get' | 'findByCode'>,
): CartLine[] {
  const next = lines.map((line) => {
    const match = line.code === null ? null : catalog.findByCode(line.code);
    const product = catalog.get(line.productId);
    const now =
      match?.product.id === line.productId
        ? lineFromMatch(match)
        : line.code === null && product !== null
          ? lineFromProduct(product)
          : line;
    return now.description === line.description && now.factorMilli === line.factorMilli
      ? line
      : { ...line, description: now.description, factorMilli: now.factorMilli };
  });
  return next.some((line, index) => line !== lines[index]) ? next : lines;
}

/** Troca os preços pelos que o servidor mandou (preço mudou durante a venda). */
export function applyPrices(
  lines: readonly CartLine[],
  prices: readonly { index: number; unitPriceCents: number }[],
): CartLine[] {
  const next = [...lines];
  for (const price of prices) {
    const line = next[price.index];
    if (line !== undefined) next[price.index] = { ...line, unitPriceCents: price.unitPriceCents };
  }
  return next;
}

/**
 * Combos do carrinho. Como no servidor: o fardo com preço próprio não entra, e o
 * combo conta pelo preço da unidade do produto, que sai do preço da linha (já atualizado
 * pela conferência) quando o fardo é de unidades inteiras. Se a divisão não der centavos
 * inteiros (preço velho na linha, antes da conferência), usa o preço do produto no catálogo
 *: antes, o motor recebia R$ 3,3333 e a tela ficava em branco.
 */
export function cartPromotions(
  lines: readonly CartLine[],
  catalog: Pick<CatalogIndex, 'get' | 'findByCode'>,
  promotions: readonly Promotion[],
): PromotionResult {
  return applyPromotions(
    lines.map((line) => {
      const product = catalog.get(line.productId);
      const match = line.code === null ? null : catalog.findByCode(line.code);
      const eligible =
        product !== null &&
        (line.code === null || (match?.product.id === line.productId && !match.code.ownPrice));
      const wholeUnits = line.factorMilli % MILLI_PER_UNIT === 0;
      const perUnit = wholeUnits ? line.unitPriceCents / (line.factorMilli / MILLI_PER_UNIT) : NaN;
      const unitPriceCents = Number.isSafeInteger(perUnit) ? perUnit : (product?.priceCents ?? 0);
      return {
        productId: line.productId,
        qtyMilli: lineQtyMilli(line),
        unitPriceCents,
        eligible,
      };
    }),
    promotions,
  );
}

/**
 * Aviso de preço mudado durante a venda, com o novo total já com os combos: antes, o
 * aviso mostrava o total sem os combos, diferente do Total do painel, e a pessoa podia cobrar
 * o valor do aviso.
 */
export function priceChangedNotice(
  lines: readonly CartLine[],
  catalog: Pick<CatalogIndex, 'get' | 'findByCode'>,
  promotions: readonly Promotion[],
): string {
  const total = cartTotalCents(lines) - cartPromotions(lines, catalog, promotions).discountCents;
  return `O preço mudou. O total agora é ${formatBRL(total)}.`;
}

/** Um preço que mudou no cadastro durante a venda, pela linha (`lineKey`). */
export interface PriceNews {
  key: string;
  unitPriceCents: number;
}

/**
 * Junta o preço novo aos avisos desta venda: a leitura seguinte apagava o aviso antes de
 * alguém ler.
 */
export function addPriceNews(
  news: readonly PriceNews[],
  changed: readonly PriceNews[],
): PriceNews[] {
  const prices = new Map([...news, ...changed].map((item) => [item.key, item.unitPriceCents]));
  return [...prices].map(([key, unitPriceCents]) => ({ key, unitPriceCents }));
}

/** Os preços que mudaram, pela linha de cada um. */
export function changedPrices(
  lines: readonly CartLine[],
  changes: readonly { index: number; unitPriceCents: number }[],
): PriceNews[] {
  return changes.flatMap(({ index, unitPriceCents }) => {
    const line = lines[index];
    return line === undefined ? [] : [{ key: lineKey(line), unitPriceCents }];
  });
}

/**
 * "O preço mudou: Coca agora custa R$ 7,00." `null` se nada do que mudou está na venda. Com o
 * nome que a linha mostra agora: nome e preço mudados juntos no cadastro, o preço da venda subia
 * sem ninguém saber. O mesmo produto em duas linhas aparece uma vez.
 */
export function priceNewsText(
  news: readonly PriceNews[],
  lines: readonly CartLine[],
): string | null {
  const each = new Set(
    news.flatMap(({ key, unitPriceCents }) => {
      const line = lines.find((item) => lineKey(item) === key);
      return line === undefined
        ? []
        : [`${line.description} agora custa ${formatBRL(unitPriceCents)}`];
    }),
  );
  return each.size === 0 ? null : `O preço mudou: ${[...each].join('; ')}.`;
}

/** Um produto da venda que não pode ser vendido. */
export interface CartProblem {
  /** A linha (`lineKey`). */
  key: string;
  /** Curto, na linha. */
  label: string;
  /** O que há e o que fazer. */
  text: string;
}

const REFUSED_LABEL: Readonly<Record<string, string>> = {
  PRODUCT_INACTIVE: 'Fora de linha',
  PRODUCT_NOT_FOUND: 'Não existe mais',
  SALE_CODE_INVALID: 'O código mudou',
};

/** "Linha 1: gelo está…" → "Gelo está…": o número da linha não aparece na tela. */
export function withoutLineNumber(message: string): string {
  const why = message.replace(/^Linha \d+: /, '');
  return why.charAt(0).toUpperCase() + why.slice(1);
}

/** O servidor recusou uma linha: fora de linha, código que passou para outro produto. */
export function refusedLineProblem(
  lines: readonly CartLine[],
  error: { code: string; message: string; details: Record<string, unknown> | null },
): CartProblem | null {
  const index = error.details?.line;
  const line = typeof index === 'number' ? lines[index] : undefined;
  if (line === undefined) return null;
  return {
    key: lineKey(line),
    label: REFUSED_LABEL[error.code] ?? 'Não pode vender',
    text:
      withoutLineNumber(error.message) +
      (error.code === 'SALE_CODE_INVALID'
        ? ' Tire o produto (Del) e passe de novo.'
        : ' Tire o produto (Del) para continuar.'),
  };
}

type StockCheck = readonly Pick<CheckedLine, 'index' | 'shortfallMilli' | 'warning'>[];

/** Quanto há do produto, pelo que falta. Ele pode estar em duas linhas (código e nome). */
function leftOf(productId: number, lines: readonly CartLine[], checked: StockCheck): number {
  return lines.reduce((sum, line, index) => {
    if (line.productId !== productId) return sum;
    const missing = checked.find((item) => item.index === index)?.shortfallMilli ?? 0;
    return sum + lineQtyMilli(line) - missing;
  }, 0);
}

const unitsText = (milli: number): string =>
  formatQuantity(milli, { fractional: milli % MILLI_PER_UNIT !== 0 });

/**
 * O aviso de estoque de cada linha (`lineKey`), da última conferência. O fardo de 12 com 6 latas
 * na loja dizia "Sem estoque", com as 6 na mão de quem vende.
 */
export function stockLabels(
  lines: readonly CartLine[],
  checked: StockCheck,
): Map<string, { text: string; expired: boolean }> {
  const labels = new Map<string, { text: string; expired: boolean }>();
  for (const { index, warning } of checked) {
    const line = lines[index];
    if (line === undefined || warning === null) continue;
    const expired = warning === 'expired_only';
    const left = leftOf(line.productId, lines, checked);
    const text = left > 0 ? `Só há ${unitsText(left)}` : 'Sem estoque';
    labels.set(lineKey(line), { text: expired ? 'Confira a validade' : text, expired });
  }
  return labels;
}

/** Com "Não deixar vender" sem estoque: o primeiro produto que falta, e quanto há. */
export function stockProblem(lines: readonly CartLine[], checked: StockCheck): CartProblem | null {
  const short = checked.find((item) => item.shortfallMilli > 0 && lines[item.index] !== undefined);
  const line = short === undefined ? undefined : lines[short.index];
  if (short === undefined || line === undefined) return null;
  const key = lineKey(line);
  const expired = short.warning === 'expired_only';
  const left = leftOf(line.productId, lines, checked);
  if (left <= 0) {
    return {
      key,
      label: expired ? 'Só há vencido' : 'Sem estoque',
      text:
        (expired
          ? `${line.description}: no sistema só há vencido.`
          : `${line.description} está sem estoque.`) + ' Tire o produto (Del) para continuar.',
    };
  }
  const units = unitsText(left);
  return {
    key,
    label: `Só há ${units}`,
    text:
      `Só há ${units} de ${line.description} ${expired ? 'dentro da validade' : 'no estoque'}. ` +
      'Tire o produto (Del) e passe de novo só o que há.',
  };
}

/** "2 × Cerveja Pilsen, 1 × Gelo 5kg": os produtos de uma venda que só guarda os códigos. */
export function requestItemsText(
  lines: readonly SaleLineRequest[],
  catalog: Pick<CatalogIndex, 'get' | 'size'>,
): string {
  if (catalog.size === 0) return count(lines.length, 'produto', 'produtos');
  return lines
    .map((line) => {
      const product = catalog.get(line.productId);
      const code = product?.codes.find((item) => item.code === line.code);
      const name =
        product === null
          ? 'produto fora de linha'
          : saleDescription(product.name, code?.label ?? null, code?.factorMilli ?? MILLI_PER_UNIT);
      return `${String(line.packs)} × ${name}`;
    })
    .join(', ');
}

export function toRequestLines(lines: readonly CartLine[]): SaleLineRequest[] {
  return lines.map((line) => ({
    productId: line.productId,
    code: line.code,
    packs: line.packs,
    unitPriceCents: line.unitPriceCents,
  }));
}

/** O texto do campo não é dinheiro ("5o", "10..0"). */
export const NOT_A_VALUE = 'Não entendi o valor. Digite assim: 12,50';

export type PaymentChange = { ok: true; payments: PaymentInput[] } | { ok: false; error: string };

/**
 * Maior troco aceito na tela: R$ 1.000,00. Mais que isso é quase sempre um código lido
 * no campo Valor, que virava dinheiro entregue de trilhões.
 */
export const MAX_CHANGE_CENTS = 100_000;

export type PaymentSummary =
  | { kind: 'missing'; cents: number }
  | { kind: 'change'; cents: number }
  /** Pix e cartão passam do total (o total caiu depois de lançados): não há troco. */
  | { kind: 'non-cash-exceeds'; cents: number };

/** O que o painel mostra embaixo: o que falta, o troco, ou o Pix/cartão acima do total. */
export function paymentSummary(
  totalCents: number,
  payments: readonly PaymentInput[],
): PaymentSummary {
  const status = paymentStatus(totalCents, payments);
  if (status.nonCashExceeds) {
    const nonCash = payments
      .filter((payment) => payment.method !== 'cash')
      .reduce((sum, payment) => sum + payment.amountCents, 0);
    return { kind: 'non-cash-exceeds', cents: nonCash - totalCents };
  }
  if (status.remainingCents > 0) return { kind: 'missing', cents: status.remainingCents };
  return { kind: 'change', cents: status.changeCents };
}

const sumCents = (payments: readonly PaymentInput[]): number =>
  payments.reduce((sum, payment) => sum + payment.amountCents, 0);

/**
 * Já estava tudo pago, e a pessoa mudou uma forma: a outra fica com o resto. O dinheiro
 * que deu troco não muda, porque foi o que o cliente entregou.
 */
function giveWay(
  other: PaymentInput,
  amountCents: number,
  totalCents: number,
  changeCents: number,
): PaymentInput[] {
  const left = totalCents - amountCents;
  if (left <= 0) return [];
  if (other.method === 'cash' && changeCents > 0) return [other];
  return [{ ...other, amountCents: left }];
}

/**
 * A tecla da forma de pagamento:
 * - com valor digitado, a forma passa a ter esse valor (no dinheiro, o que a pessoa
 *   entregou; o troco sai dele). Digitar 0 tira a forma;
 * - em branco, a forma completa o que falta. Se ela já tem valor, fica como está: a
 *   tecla repetida e o clique duplo apagavam o troco ou trocavam o valor recebido;
 * - com tudo pago e uma só outra forma, é ela que muda: "não, é Pix" é uma tecla, e
 *   corrigir uma das duas acerta a outra.
 * Pix e cartão não passam do total (troco só em dinheiro). Se passaram, porque o total caiu, a
 * tecla em branco acerta a forma.
 */
export function setPayment(
  payments: readonly PaymentInput[],
  method: PaymentMethod,
  typedCents: number | null,
  totalCents: number,
): PaymentChange {
  const now = paymentStatus(totalCents, payments);
  const used = payments.find((payment) => payment.method === method);
  if (typedCents === null && used !== undefined && !now.nonCashExceeds) {
    if (now.remainingCents === 0) return { ok: true, payments: [...payments] };
    return {
      ok: false,
      error:
        `${PAYMENT_METHOD_LABELS[method]} já está com ${formatBRL(used.amountCents)}. ` +
        `Para mudar, digite o valor e tecle ${PAYMENT_KEY_OF[method]}.`,
    };
  }
  let others = payments.filter((payment) => payment.method !== method);
  let room = paymentStatus(totalCents, others).remainingCents;
  const [other, another] = others;
  const paid = now.remainingCents === 0 && !now.nonCashExceeds && other !== undefined;
  // Dinheiro digitado que cobre a parte dele é o que o cliente entregou: só muda o troco.
  const handed = method === 'cash' && room > 0 && (typedCents ?? 0) >= room;
  if (paid && another === undefined && typedCents !== 0 && !handed) {
    others = giveWay(other, typedCents ?? totalCents, totalCents, now.changeCents);
    room = totalCents;
  } else if (paid && (typedCents === null || (method !== 'cash' && typedCents > room))) {
    return {
      ok: false,
      error: 'Já está tudo pago. Para trocar uma forma, tecle 0 e a tecla dela.',
    };
  }
  const amount = typedCents ?? room;
  if (method !== 'cash' && amount > room) {
    return {
      ok: false,
      error: `Pix e cartão não têm troco: aqui, no máximo ${formatBRL(room)}.`,
    };
  }
  if (method === 'cash' && typedCents !== 0) {
    const nonCash = sumCents(others);
    // Com Pix/cartão cobrindo o total, o dinheiro voltaria inteiro como troco, e o
    // painel mostrava um troco que o comprovante não mostra.
    if (nonCash >= totalCents) {
      return {
        ok: false,
        error:
          'O Pix ou o cartão já paga tudo. Para receber em dinheiro, tire um deles: 0 e a ' +
          'tecla dele.',
      };
    }
    if (amount + nonCash - totalCents > MAX_CHANGE_CENTS) {
      return {
        ok: false,
        error: 'O troco passou de R$\u00a01.000,00. Confira o valor.',
      };
    }
  }
  if (amount <= 0) return { ok: true, payments: others };
  const mine = { method, amountCents: amount };
  const kept = payments.flatMap((payment) =>
    payment.method === method ? [mine] : others.filter((item) => item.method === payment.method),
  );
  return { ok: true, payments: used === undefined ? [...kept, mine] : kept };
}

/**
 * Tecla na pergunta "Limpar a venda?": só S limpa, Esc volta. O Enter não serve: o
 * leitor manda Enter no fim de cada código, e uma leitura logo depois de um Esc sem querer
 * limpava a venda toda.
 */
export function clearDialogAction(key: string): 'confirm' | 'cancel' | null {
  if (key === 's' || key === 'S') return 'confirm';
  if (key === 'Escape') return 'cancel';
  return null;
}

/** Tempo em que o Enter vazio não apaga o comprovante recém-mostrado. */
export const RECEIPT_GUARD_MS = 1500;

/**
 * O Enter vazio no campo de leitura apaga o comprovante? Só depois de um tempo: o
 * servidor local responde em ~20 ms, e o segundo Enter do pagamento (hábito, tecla que
 * repetiu) já caía no campo vazio e apagava o troco antes de ser lido.
 */
export function canDismissReceipt(shownAt: number | null, now: number): boolean {
  return shownAt === null || now - shownAt >= RECEIPT_GUARD_MS;
}

/** Tempo para ler o comprovante e o troco antes de o próximo produto tomar o lugar dele. */
export const RECEIPT_READ_MS = 4000;

/**
 * O próximo produto tira o comprovante da tela? Se ele acabou de aparecer, fica uma linha com o
 * número e o troco: com o servidor lento, o produto do próximo cliente já esperava na
 * fila, e ninguém via quanto dar de troco.
 */
export function receiptWasRead(shownAt: number | null, now: number): boolean {
  return shownAt === null || now - shownAt >= RECEIPT_READ_MS;
}

/** "Venda nº 12 concluída. Troco R$ 14,50." */
export function saleDoneText(sale: { id: number; changeCents: number }): string {
  const change = sale.changeCents > 0 ? ` Troco ${formatBRL(sale.changeCents)}.` : '';
  return `Venda nº ${String(sale.id)} concluída.${change}`;
}

export const CART_KEY = 'pdv.carrinho';
/** O identificador da venda em andamento, guardado junto do carrinho. */
export const CART_ID_KEY = 'pdv.carrinhoId';

const CLIENT_ID = /^[0-9a-f-]{36}$/;

/** As leituras que esperam, só desta janela: recarregar não as perde. */
export const WAITING_KEY = 'pdv.leiturasEsperando';

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Um produto lido quando a venda não podia recebê-lo. */
export interface WaitingScan {
  text: string;
  /** A venda que estava sendo gravada: o produto é do próximo cliente. */
  after: string | null;
}

export function loadWaiting(storage: Pick<Storage, 'getItem'>): WaitingScan[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(WAITING_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return (value as (Partial<WaitingScan> | null)[]).flatMap((item) =>
      typeof item?.text === 'string' ? [{ text: item.text, after: item.after ?? null }] : [],
    );
  } catch {
    return [];
  }
}

export function saveWaiting(storage: KeyValueStorage, scans: readonly WaitingScan[]): void {
  if (scans.length === 0) storage.removeItem(WAITING_KEY);
  else storage.setItem(WAITING_KEY, JSON.stringify(scans));
}

/**
 * O produto ainda espera? Sim, enquanto a venda do cliente anterior estiver na tela: recusada
 * (caixa fechado, preço mudado), ela voltava, e o produto do próximo entrava nela.
 */
export function waitsForSale(storage: Pick<Storage, 'getItem'>, scan: WaitingScan): boolean {
  return scan.after !== null && storage.getItem(CART_ID_KEY) === scan.after;
}

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Linha guardada com a forma certa: números inteiros, texto onde é texto. */
function isCartLine(value: unknown): value is CartLine {
  if (typeof value !== 'object' || value === null) return false;
  const line = value as Record<string, unknown>;
  return (
    isPositiveInteger(line.productId) &&
    isPositiveInteger(line.factorMilli) &&
    isPositiveInteger(line.packs) &&
    typeof line.unitPriceCents === 'number' &&
    Number.isSafeInteger(line.unitPriceCents) &&
    line.unitPriceCents >= 0 &&
    typeof line.description === 'string' &&
    (line.code === null || typeof line.code === 'string')
  );
}

/**
 * O carrinho em andamento, guardado a cada mudança. Linha com defeito sai: antes, uma
 * linha estranha guardada travava a tela de novo a cada recarga.
 */
export function loadCart(storage: KeyValueStorage, key: string = CART_KEY): CartLine[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value.filter(isCartLine) : [];
  } catch {
    return [];
  }
}

export function saveCart(
  storage: KeyValueStorage,
  lines: readonly CartLine[],
  key: string = CART_KEY,
): void {
  if (lines.length === 0) {
    storage.removeItem(key);
    storage.removeItem(CART_ID_KEY);
    return;
  }
  storage.setItem(key, JSON.stringify(lines));
  // Identificador estragado: o servidor recusaria toda venda até limpar.
  if (!CLIENT_ID.test(storage.getItem(CART_ID_KEY) ?? '')) {
    storage.setItem(CART_ID_KEY, newClientId());
  }
}

/**
 * O identificador da venda em andamento: um só, do primeiro produto até ela sair da tela
 *. Enviada de novo depois de um erro, de recarregar ou de outra aba, é a mesma venda
 * para o servidor, que não a grava duas vezes. Antes, cada "Concluir" criava outro.
 */
export function cartClientId(storage: Pick<Storage, 'getItem'>): string {
  return storage.getItem(CART_ID_KEY) ?? newClientId();
}

/**
 * O carrinho guardado antes da 1.2.1 não tem identificador: com uma venda pendente, é o dela, e
 * sai junto quando ela for confirmada.
 */
export function adoptPendingCart(storage: KeyValueStorage, pendingId: string): void {
  if (storage.getItem(CART_KEY) !== null && storage.getItem(CART_ID_KEY) === null) {
    storage.setItem(CART_ID_KEY, pendingId);
  }
}

/** Traz de volta os produtos que "Limpar tudo" tirou: a venda continua sendo a mesma. */
export function restoreCart(
  storage: KeyValueStorage,
  lines: readonly CartLine[],
  clientId: string,
): void {
  storage.setItem(CART_ID_KEY, clientId);
  saveCart(storage, lines);
}

/** O que está na tela e não estava na venda: o que foi passado depois de ela ser enviada. */
export function linesNotSold(
  lines: readonly CartLine[],
  sold: readonly Pick<SaleLineRequest, 'productId' | 'code' | 'packs'>[],
): CartLine[] {
  const packs = new Map<string, number>();
  for (const line of sold) packs.set(lineKey(line), (packs.get(lineKey(line)) ?? 0) + line.packs);
  return lines.flatMap((line) => {
    const taken = Math.min(line.packs, packs.get(lineKey(line)) ?? 0);
    packs.set(lineKey(line), (packs.get(lineKey(line)) ?? 0) - taken);
    return taken === line.packs ? [] : [{ ...line, packs: line.packs - taken }];
  });
}

/**
 * Como ficou o carrinho guardado depois de uma venda ser gravada: `empty`, saiu todo; `kept`,
 * ficou o que foi passado depois dela; `other`, já era de outra venda e não foi mexido.
 */
export type CartAfterSale = 'empty' | 'kept' | 'other';

/**
 * A venda foi gravada: os produtos dela saem do carrinho guardado, se ele ainda é o dela
 *. O que foi passado depois de ela ser enviada (de outra aba, ou com ela guardada para
 * conferir) fica, como uma venda nova: o carrinho inteiro saía, e o produto ia embora sem ser
 * cobrado.
 */
export function clearSoldCart(
  storage: KeyValueStorage,
  clientId: string,
  sold: readonly Pick<SaleLineRequest, 'productId' | 'code' | 'packs'>[],
): CartAfterSale {
  const current = storage.getItem(CART_ID_KEY);
  if (current !== null && current !== clientId) return 'other';
  const left = linesNotSold(loadCart(storage), sold);
  if (left.length === 0) {
    saveCart(storage, []);
    return 'empty';
  }
  restoreCart(storage, left, newClientId());
  return 'kept';
}
