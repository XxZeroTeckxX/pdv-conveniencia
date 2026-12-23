// O que foi lido ou digitado no campo da venda e o que fazer com isso: pôr o
// produto, abrir a busca pelo nome, abrir o cadastro rápido ou dizer o que está errado.
import { checkCode, MAX_SCAN_QTY } from '@pdv/domain';
import type { CatalogIndex, CatalogProduct, CodeMatch } from './catalog.ts';
import { lineFromMatch, lineFromProduct } from './sale-state.ts';
import type { CartLine } from '@pdv/domain';

const QUANTITY = /^\s*(\d+)\s*\*\s*/;
/** O QR Code da embalagem: um endereço da internet (o ":" muda com o teclado do computador). */
const WEB_ADDRESS = /^https?\W/i;
const QR_CODE_TEXT = 'Era o QR Code da embalagem. Passe o código de barras.';
export const QUANTITY_HINT = `A quantidade antes do * vai de 1 a ${String(MAX_SCAN_QTY)}.`;

export interface TypedQuantity {
  /** Quantos: 1 se a pessoa não disse; `null` se a quantidade não vale. */
  packs: number | null;
  /** O que vem depois do `*` (ou o texto todo). */
  rest: string;
  /** Onde o resto começa no texto. */
  start: number;
}

/** "3*gelo" → 3 e "gelo"; "3*" → 3 e ""; "gelo" → 1 e "gelo". */
export function splitQuantity(text: string): TypedQuantity {
  const match = QUANTITY.exec(text);
  const start = match?.[0].length ?? 0;
  const packs = match === null ? 1 : Number(match[1]);
  return {
    packs: packs >= 1 && packs <= MAX_SCAN_QTY ? packs : null,
    rest: text.slice(start).trim(),
    start,
  };
}

/**
 * O que uma leitura do leitor vale na venda: o código, com a quantidade se havia só
 * ela no campo ("3*"). Outro texto esquecido no campo não gruda mais no código.
 */
export function scannedText(fields: readonly string[], code: string): string {
  const quantity = fields.find((text) => {
    const { rest, start } = splitQuantity(text);
    return start > 0 && rest === '';
  });
  return (quantity ?? '') + code;
}

/** O texto lido, cortado se for comprido demais para uma mensagem. */
const shortText = (text: string): string => (text.length > 30 ? `${text.slice(0, 25)}…` : text);

export type SaleEntry =
  | { kind: 'empty' }
  /** Só "3*": espera o produto. */
  | { kind: 'quantity'; packs: number }
  | { kind: 'add'; match: CodeMatch; packs: number }
  /** É um pedaço de nome: a busca abre com o texto. */
  | { kind: 'search' }
  /** Código sem cadastro; `warning`: o código de barras parece errado. */
  | { kind: 'register'; code: string; packs: number; warning: string | null }
  | { kind: 'error'; message: string };

/** Números curtos digitados são valor ou quantidade, não código de produto novo. */
const SHORT_NUMBER = /^\d{1,4}$/;

/**
 * Lê o campo da venda. `typed`: foi digitado (e não lido pelo leitor), e aí pode ser um nome:
 * antes, "gelo" e Enter abria "Produto novo" com o código GELO.
 */
export function readEntry(
  text: string,
  catalog: Pick<CatalogIndex, 'findByCode' | 'search'>,
  typed: boolean,
): SaleEntry {
  const { packs, rest, start } = splitQuantity(text);
  if (packs === null) return { kind: 'error', message: QUANTITY_HINT };
  if (rest === '') return start === 0 ? { kind: 'empty' } : { kind: 'quantity', packs };
  const misread: SaleEntry = {
    kind: 'error',
    message: `Não entendi “${shortText(text.trim())}”. Passe de novo.`,
  };
  if (WEB_ADDRESS.test(rest)) {
    return { kind: 'error', message: QR_CODE_TEXT };
  }
  if (rest.includes('*')) return misread;
  // O código como está na embalagem, com espaços, também vale.
  const match = catalog.findByCode(rest);
  if (match !== null) return { kind: 'add', match, packs };
  const onlyDigits = /^[\d\s]+$/.test(rest);
  if (typed && !onlyDigits && catalog.search(rest).length > 0) return { kind: 'search' };
  if (/\s/.test(rest) && !onlyDigits) {
    return typed ? { kind: 'error', message: `Nenhum produto com “${rest}” no nome.` } : misread;
  }
  const checked = checkCode(rest);
  if (!checked.ok) return { kind: 'error', message: `${shortText(rest)}: ${checked.message}` };
  if (typed && SHORT_NUMBER.test(checked.code)) {
    return { kind: 'error', message: `Nenhum produto com o código ${checked.code}.` };
  }
  return { kind: 'register', code: checked.code, packs, warning: checked.warning };
}

/** Por que o que o leitor mandou não serve de código; `null` se serve. */
export function misreadText(code: string): string | null {
  if (WEB_ADDRESS.test(code)) return QR_CODE_TEXT;
  const checked = checkCode(code);
  return checked.ok ? null : `${shortText(code)}: ${checked.message}`;
}

/**
 * O que a busca (F2) põe no carrinho. Se o texto é um código lido do produto
 * escolhido (o leitor passou ali mesmo, ou "3*código"), vale como a leitura: o fardo entra
 * como fardo, com o preço dele. Antes, entrava 1 unidade pelo preço da unidade. Pelo nome,
 * uma unidade do produto, sem código. A quantidade vale dos dois jeitos ("3*gelo").
 */
export function lineFromSearch(
  catalog: Pick<CatalogIndex, 'findByCode'>,
  query: string,
  product: CatalogProduct,
): { line: Omit<CartLine, 'packs'>; packs: number } {
  const { packs, rest } = splitQuantity(query);
  const match = catalog.findByCode(rest);
  return {
    line: match?.product.id === product.id ? lineFromMatch(match) : lineFromProduct(product),
    packs: packs ?? 1,
  };
}
