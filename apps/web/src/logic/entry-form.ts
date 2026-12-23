// Formulário da entrada de mercadoria: cada código lido vira uma linha; o custo
// é digitado por embalagem ou pelo total da linha, e um calcula o outro. Sem tela, para
// testar.
import {
  divideRoundHalfUp,
  entryQuantity,
  formatBRL,
  formatCentsNumber,
  formatUnitCostNumber,
  MAX_ENTRY_LINE_COST_CENTS,
  MAX_ENTRY_LINES,
  MAX_STOCK_QTY_MILLI,
  MILLI_PER_UNIT,
  packName,
  parseBRL,
  parseDate,
  parseUnitCost,
  storeDate,
  UNIT_COST_PER_REAL,
  unitCostOf,
  type UnitCost,
} from '@pdv/domain';
import { midSentence } from './text.ts';
import { newExpiryProblem } from './typed-date.ts';
import { isTooBig, isTooMuchMoney, typedWhole } from './typed-number.ts';

type CostBasis = 'pack' | 'total';

/** Os dois custos como estavam quando a pessoa começou a mexer em um deles (ver `typeCost`). */
interface CostsBefore {
  field: CostBasis;
  packCost: string;
  total: string;
  costBasis: CostBasis;
}

export interface EntryLineForm {
  key: number;
  productId: number;
  productName: string;
  tracksExpiry: boolean;
  /** Código lido; vazio = unidades soltas. */
  packCode: string | null;
  packFactorMilli: number;
  packLabel: string;
  packs: string;
  packCost: string;
  total: string;
  /** Qual dos dois custos a pessoa digitou por último: é ele que vale. */
  costBasis: CostBasis;
  /** Validade como digitada (dd/mm/aaaa). */
  expiry: string;
  /** Preço de venda da unidade, para desconfiar do custo (ver `costWarning`). */
  priceCents?: number | undefined;
  before?: CostsBefore | undefined;
}

export interface ScannedProduct {
  id: number;
  name: string;
  tracksExpiry: boolean;
  priceCents: number;
}

export interface ScannedCode {
  code: string;
  factorMilli: number;
  label: string | null;
}

let nextKey = 0;

/** As linhas guardadas de outra vez ganham chaves novas, que não se repetem. */
export function withNewKeys(lines: readonly EntryLineForm[]): EntryLineForm[] {
  return lines.map((line) => {
    nextKey += 1;
    return { ...line, key: nextKey };
  });
}

/** "Fardo 12", "Unidade" ou "Fardo com 6". */
export function packLabel(code: ScannedCode | null): string {
  if (code === null || code.factorMilli === MILLI_PER_UNIT) return code?.label ?? 'Unidade';
  return packName(code.label, code.factorMilli);
}

export function newEntryLine(product: ScannedProduct, code: ScannedCode | null): EntryLineForm {
  nextKey += 1;
  return {
    key: nextKey,
    productId: product.id,
    productName: product.name,
    tracksExpiry: product.tracksExpiry,
    packCode: code?.code ?? null,
    packFactorMilli: code?.factorMilli ?? MILLI_PER_UNIT,
    packLabel: packLabel(code),
    packs: '1',
    packCost: '',
    total: '',
    costBasis: 'pack',
    expiry: '',
    priceCents: product.priceCents,
  };
}

/**
 * Leu um código: o mesmo produto e a mesma embalagem da última linha somam uma embalagem
 * (passar o leitor três vezes no fardo, ou "3*" e uma vez, = 3 fardos); senão, linha nova.
 */
export function addScanned(
  lines: EntryLineForm[],
  product: ScannedProduct,
  code: ScannedCode | null,
  added = 1,
): EntryLineForm[] {
  const last = lines.at(-1);
  const packCode = code?.code ?? null;
  if (last !== undefined && last.productId === product.id && last.packCode === packCode) {
    const packs = typedWhole(last.packs);
    if (packs !== null) return [...lines.slice(0, -1), setPacks(last, String(packs + added))];
  }
  return [...lines, setPacks(newEntryLine(product, code), String(added))];
}

/** Mais uma embalagem da mesma linha, para outra validade, com o mesmo custo de cada. */
export function extraLine(line: EntryLineForm): EntryLineForm {
  nextKey += 1;
  return setPacks({ ...line, key: nextKey, costBasis: 'pack', expiry: '' }, '1');
}

/**
 * Separa `packs` embalagens da linha para outra validade. A quantidade e o custo se repartem:
 * o total da nota não muda. Antes a linha era copiada inteira, e o total dobrava.
 */
export function splitLine(
  line: EntryLineForm,
  packs: number,
  expiry: string,
): [EntryLineForm, EntryLineForm] {
  const all = typedWhole(line.packs) ?? 0;
  if (packs < 1 || packs >= all) throw new RangeError('Separação inválida');
  nextKey += 1;
  const rest = { ...line, packs: String(all - packs), before: undefined };
  const other = { ...rest, key: nextKey, packs: String(packs), expiry };
  const total = lineTotalCents(line);
  if (total === null) return [rest, other];
  if (line.costBasis === 'pack') {
    const parts: [EntryLineForm, EntryLineForm] = [syncCosts(rest), syncCosts(other)];
    if ((lineTotalCents(parts[0]) ?? 0) + (lineTotalCents(parts[1]) ?? 0) === total) return parts;
  }
  // Vale o total da linha, repartido ao centavo.
  const otherTotal = divideRoundHalfUp(total * packs, all);
  return [
    setTotal(rest, formatCentsNumber(total - otherTotal)),
    setTotal(other, formatCentsNumber(otherTotal)),
  ];
}

/** O que mudou no cadastro com a entrada aberta (o servidor avisa ao salvar). */
export function refreshLine(
  line: EntryLineForm,
  changed: { packFactorMilli?: number; tracksExpiry?: boolean },
): EntryLineForm {
  const factorMilli = changed.packFactorMilli ?? line.packFactorMilli;
  return {
    ...line,
    tracksExpiry: changed.tracksExpiry ?? line.tracksExpiry,
    packFactorMilli: factorMilli,
    packLabel:
      factorMilli === line.packFactorMilli
        ? line.packLabel
        : packLabel({ code: line.packCode ?? '', factorMilli, label: null }),
  };
}

/** Total de `packs` embalagens, com o custo de cada em até 4 casas, como vem na nota. */
function totalOf(packs: number, packCost: string): number | null {
  const cost = parseUnitCost(packCost);
  if (cost === null) return null;
  const total = divideRoundHalfUp(packs * cost, UNIT_COST_PER_REAL / 100);
  return total <= MAX_ENTRY_LINE_COST_CENTS ? total : null;
}

/** Recalcula o custo que a pessoa não digitou; sem quantidade, ele fica em branco. */
function syncCosts(line: EntryLineForm): EntryLineForm {
  const packs = typedWhole(line.packs);
  if (packs === null || packs === 0) {
    return line.costBasis === 'pack' ? { ...line, total: '' } : { ...line, packCost: '' };
  }
  if (line.costBasis === 'pack') {
    const total = totalOf(packs, line.packCost);
    return { ...line, total: total === null ? '' : formatCentsNumber(total) };
  }
  const total = parseBRL(line.total);
  return {
    ...line,
    packCost: total === null ? '' : formatCentsNumber(divideRoundHalfUp(total, packs)),
  };
}

export function setPacks(line: EntryLineForm, text: string): EntryLineForm {
  return syncCosts({ ...line, packs: text, before: undefined });
}

/**
 * O custo digitado passa a valer, e o outro é calculado por ele. Se o texto volta a ser o que
 * era, nada foi digitado, e os dois voltam: o leitor escreve o código no campo com o cursor, e
 * a tela devolve o que havia. Antes, o custo calculado passava a valer, e a leitura seguinte
 * do mesmo fardo dividia o custo de cada um.
 */
function typeCost(line: EntryLineForm, field: CostBasis, text: string): EntryLineForm {
  const { packCost, total, costBasis } = line;
  const before = line.before?.field === field ? line.before : { field, packCost, total, costBasis };
  if (text === (field === 'pack' ? before.packCost : before.total)) {
    return {
      ...line,
      packCost: before.packCost,
      total: before.total,
      costBasis: before.costBasis,
      before: undefined,
    };
  }
  const typed = field === 'pack' ? { packCost: text } : { total: text };
  return syncCosts({ ...line, ...typed, costBasis: field, before });
}

export function setPackCost(line: EntryLineForm, text: string): EntryLineForm {
  return typeCost(line, 'pack', text);
}

export function setTotal(line: EntryLineForm, text: string): EntryLineForm {
  return typeCost(line, 'total', text);
}

/** Unidades da linha, em milésimos; `null` sem quantidade ou acima do limite do sistema. */
export function lineQtyMilli(line: EntryLineForm): number | null {
  const packs = typedWhole(line.packs);
  if (packs === null || packs === 0) return null;
  const qtyMilli = entryQuantity(packs, line.packFactorMilli);
  return qtyMilli <= MAX_STOCK_QTY_MILLI ? qtyMilli : null;
}

/** Custo total da linha em centavos, pelo campo que vale; `null` se falta ou passa do limite. */
export function lineTotalCents(line: EntryLineForm): number | null {
  if (line.costBasis === 'total') return parseBRL(line.total);
  const packs = typedWhole(line.packs);
  return packs === null || packs === 0 ? null : totalOf(packs, line.packCost);
}

/** Custo por unidade da linha (o que vira o custo do produto). */
export function lineUnitCost(line: EntryLineForm): UnitCost | null {
  const qty = lineQtyMilli(line);
  const total = lineTotalCents(line);
  return qty === null || total === null ? null : unitCostOf(total, qty);
}

export interface EntryBody {
  note: string | null;
  lines: {
    productId: number;
    packCode: string | null;
    packFactorMilli: number;
    packs: number;
    totalCostCents: number;
    expiryDate: string | null;
  }[];
}

/**
 * O custo que parece ser o de outra embalagem. A nota diz "6 fardos a 38,40", e a pessoa passa
 * a lata: 38,40 por lata entrava calado, e o lucro saía errado em milhares de reais.
 */
export function costWarning(line: EntryLineForm): string | null {
  const { priceCents } = line;
  const cost = lineUnitCost(line);
  const packs = typedWhole(line.packs);
  const total = lineTotalCents(line);
  if (priceCents === undefined || cost === null || !packs || !total) return null;
  const price = `o preço de venda (${formatBRL(priceCents)})`;
  const single = line.packFactorMilli === MILLI_PER_UNIT;
  if (cost > (priceCents * UNIT_COST_PER_REAL) / 100) {
    return (
      `Cada unidade custa R$ ${formatUnitCostNumber(cost)}, mais que ${price}.` +
      (single ? ' É o custo do fardo?' : '')
    );
  }
  if (!single && total < packs * priceCents) {
    return (
      `${line.packLabel} custa menos que uma unidade vendida (${formatBRL(priceCents)}). ` +
      'É o custo de uma só?'
    );
  }
  return null;
}

/** Campo da linha que precisa de conserto. */
export type EntryField = 'packs' | 'cost' | 'total' | 'expiry';

/** O campo do custo que vale: o erro leva o cursor até ele. */
export function costField(line: EntryLineForm): EntryField {
  return line.costBasis === 'total' ? 'total' : 'cost';
}

/** Onde está o problema, para levar o cursor até lá numa nota comprida. */
export interface LineProblem {
  key: number;
  field: EntryField;
  text: string;
}

export type BuildEntryResult =
  { ok: true; body: EntryBody } | { ok: false; error: string; problem: LineProblem | null };

function packsProblem(line: EntryLineForm): string | null {
  const typed = line.packs.trim();
  const packs = typedWhole(typed);
  if (typed === '' || packs === 0) return 'digite quantos chegaram';
  if (isTooBig(typed)) return 'no máximo 10.000 unidades por linha';
  if (packs === null) return `a quantidade "${typed}" não é um número inteiro`;
  if (lineQtyMilli(line) === null) return 'no máximo 10.000 unidades por linha';
  return null;
}

function costProblem(line: EntryLineForm): string | null {
  if (lineTotalCents(line) !== null) return null;
  const typed = (line.costBasis === 'total' ? line.total : line.packCost).trim();
  if (typed === '') return 'digite o custo de cada um ou o total';
  if (isTooMuchMoney(typed) || (line.costBasis === 'pack' && parseUnitCost(typed) !== null)) {
    return `o total passa de ${formatBRL(MAX_ENTRY_LINE_COST_CENTS)}`;
  }
  return `não entendi o custo "${typed}". Ex.: 12,50`;
}

function expiryProblem(line: EntryLineForm, today: string): string | null {
  if (!line.tracksExpiry) return null;
  const problem = newExpiryProblem(line.expiry, 'Digite a validade (dd/mm/aaaa).', today);
  // "Linha 9 (Desodorante): digite a validade…", com o ponto de quem escreve a frase.
  return problem === null ? null : midSentence(problem).slice(0, -1);
}

/** O primeiro problema da linha, com o campo dele. */
export function lineProblem(line: EntryLineForm, today: string): LineProblem | null {
  const checks: [EntryField, string | null][] = [
    ['packs', packsProblem(line)],
    [costField(line), costProblem(line)],
    ['expiry', expiryProblem(line, today)],
  ];
  const found = checks.find(([, text]) => text !== null);
  return found === undefined ? null : { key: line.key, field: found[0], text: found[1] ?? '' };
}

/** "Linha 9 (Desodorante): digite a validade (dd/mm/aaaa)." */
export function problemText(lines: EntryLineForm[], problem: LineProblem): string {
  const index = lines.findIndex((line) => line.key === problem.key);
  return `Linha ${String(index + 1)} (${lines[index]?.productName ?? '?'}): ${problem.text}.`;
}

/** Confere as linhas e monta a entrada para a API. `today`: a data de hoje na loja. */
export function buildEntry(
  note: string,
  lines: EntryLineForm[],
  today: string = storeDate(new Date()),
): BuildEntryResult {
  if (lines.length === 0) {
    return { ok: false, error: 'Passe o leitor em pelo menos um produto.', problem: null };
  }
  if (lines.length > MAX_ENTRY_LINES) {
    const error = `No máximo ${String(MAX_ENTRY_LINES)} linhas por entrada.`;
    return { ok: false, error, problem: null };
  }
  const body: EntryBody = { note: note.trim() === '' ? null : note.trim(), lines: [] };
  for (const line of lines) {
    const problem = lineProblem(line, today);
    if (problem !== null) return { ok: false, error: problemText(lines, problem), problem };
    body.lines.push({
      productId: line.productId,
      packCode: line.packCode,
      packFactorMilli: line.packFactorMilli,
      packs: typedWhole(line.packs) ?? 0,
      totalCostCents: lineTotalCents(line) ?? 0,
      expiryDate: line.tracksExpiry ? parseDate(line.expiry) : null,
    });
  }
  return { ok: true, body };
}

/** Soma dos custos das linhas que já têm custo. */
export function entryTotal(lines: EntryLineForm[]): number {
  return lines.reduce((sum, line) => sum + (lineTotalCents(line) ?? 0), 0);
}
