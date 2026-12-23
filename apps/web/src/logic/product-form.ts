// Formulário de produto: o que a pessoa digita (texto) vira o produto que a API
// recebe (inteiros), e o produto salvo volta para os campos. Sem tela, para testar.
import {
  checkCode,
  divideRoundHalfUp,
  formatBRL,
  formatCentsNumber,
  formatQuantity,
  formatUnitCostNumber,
  MAX_EXPIRY_ALERT_DAYS,
  MAX_PACK_FACTOR_MILLI,
  MAX_PRICE_CENTS,
  MILLI_PER_UNIT,
  normalizeCode,
  packPriceCents,
  parseBRL,
  parseUnitCost,
} from '@pdv/domain';
import type { CodeInputBody, PriceChange, Product, ProductInputBody } from '../api/types.ts';
import { mergeFields, sameFields, type FieldReaders } from './form-merge.ts';
import { profitPercent } from './product-list.ts';
import { count, midSentence } from './text.ts';
import {
  isTooBig,
  isTooMuchMoney,
  MAX_TYPED_WHOLE,
  moneyProblem,
  typedWhole,
} from './typed-number.ts';

export interface CodeRow {
  /** Chave estável da linha na tela. */
  key: number;
  code: string;
  /** Quantas unidades a embalagem tem ("1" = a unidade). */
  units: string;
  label: string;
  /** Preço próprio da embalagem; vazio = unidades × preço da unidade. */
  ownPrice: string;
}

export interface ProductForm {
  name: string;
  /** Id da categoria em texto; vazio = sem categoria. */
  categoryId: string;
  price: string;
  cost: string;
  /** Avisar quando restar menos que isto; vazio = não avisar. */
  minStock: string;
  tracksExpiry: boolean;
  /** Vazio = o prazo dos Ajustes. */
  expiryAlertDays: string;
  active: boolean;
  codes: CodeRow[];
}

let nextKey = 1;

export function newCodeRow(code = '', units = '1'): CodeRow {
  nextKey += 1;
  return { key: nextKey, code, units, label: '', ownPrice: '' };
}

/** Produto novo; com `code`, já vem com o código lido pelo leitor. */
export function emptyForm(code = ''): ProductForm {
  return {
    name: '',
    categoryId: '',
    price: '',
    cost: '',
    minStock: '',
    tracksExpiry: false,
    expiryAlertDays: '',
    active: true,
    codes: [newCodeRow(code)],
  };
}

function unitsText(factorMilli: number): string {
  return String(factorMilli / MILLI_PER_UNIT);
}

export function formFromProduct(product: Product): ProductForm {
  return {
    name: product.name,
    categoryId: product.categoryId === null ? '' : String(product.categoryId),
    price: formatCentsNumber(product.priceCents),
    // Sem custo, o campo fica vazio: em "0,00", digitar 2,08 dava "0,002,08".
    cost: product.refCost === 0 ? '' : formatUnitCostNumber(product.refCost),
    minStock: product.minStockMilli === 0 ? '' : unitsText(product.minStockMilli),
    tracksExpiry: product.tracksExpiry,
    expiryAlertDays: product.expiryAlertDays === null ? '' : String(product.expiryAlertDays),
    active: product.active,
    codes: product.codes.map((code) => ({
      ...newCodeRow(code.code, unitsText(code.factorMilli)),
      label: code.label ?? '',
      ownPrice: code.ownPriceCents === null ? '' : formatCentsNumber(code.ownPriceCents),
    })),
  };
}

/** Outra linha: o primeiro código é o da unidade; dos outros, só a pessoa sabe. */
export function anotherCodeRow(codes: readonly CodeRow[]): CodeRow {
  return newCodeRow('', codes.every((row) => row.code.trim() === '') ? '1' : '');
}

export interface ScannedCodeResult {
  form: ProductForm;
  /** A linha do código. */
  row: CodeRow;
  /** Já estava na lista. */
  already: boolean;
}

/**
 * Um código lido com o cadastro aberto: vai para a linha vazia ou para uma linha nova,
 * sem mexer nos que já estão lá. O que já está na lista não entra de novo.
 */
export function addScannedCode(
  form: ProductForm,
  code: string,
  units = anotherCodeRow(form.codes).units,
): ScannedCodeResult {
  const normalized = normalizeCode(code);
  const there = form.codes.find((row) => normalizeCode(row.code) === normalized);
  if (there !== undefined) return { form, row: there, already: true };
  const empty = form.codes.find((row) => row.code.trim() === '');
  const row = empty === undefined ? newCodeRow(code, units) : { ...empty, code };
  const codes =
    empty === undefined
      ? [...form.codes, row]
      : form.codes.map((item) => (item === empty ? row : item));
  return { form: { ...form, codes }, row, already: false };
}

/**
 * O produto salvo, com os códigos na ordem em que estavam na tela: o servidor os devolve em
 * outra, e quem ia consertar "a segunda linha" mexia na primeira.
 */
export function inTypedOrder(saved: ProductForm, typed: ProductForm): ProductForm {
  const place = new Map(typed.codes.map((row, index) => [normalizeCode(row.code), index]));
  const placeOf = (row: CodeRow): number => place.get(normalizeCode(row.code)) ?? place.size;
  return {
    ...saved,
    codes: saved.codes
      .toSorted((a, b) => placeOf(a) - placeOf(b))
      .map((row) => ({ ...row, key: typed.codes[placeOf(row)]?.key ?? row.key })),
  };
}

/** Linha em que ninguém escreveu nada: não conta. */
function isBlank(row: CodeRow): boolean {
  return (
    row.code.trim() === '' &&
    row.label.trim() === '' &&
    row.ownPrice.trim() === '' &&
    (row.units.trim() === '' || row.units.trim() === '1')
  );
}

/** A linha para comparar: "6" e "6,00" são o mesmo preço. */
function rowKey(row: CodeRow): string {
  return JSON.stringify([
    normalizeCode(row.code),
    typedWhole(row.units) ?? row.units.trim(),
    row.label.trim().replace(/\s+/g, ' '),
    parseBRL(row.ownPrice) ?? row.ownPrice.trim(),
  ]);
}

type SimpleField = Exclude<keyof ProductForm, 'codes'>;

/** Os dias de aviso só valem para quem tem validade. */
const READERS: FieldReaders<ProductForm, SimpleField> = {
  name: (form) => form.name.trim().replace(/\s+/g, ' '),
  price: (form) => parseBRL(form.price) ?? form.price.trim(),
  cost: (form) => (form.cost.trim() === '' ? 0 : (parseUnitCost(form.cost) ?? form.cost.trim())),
  categoryId: (form) => form.categoryId,
  minStock: (form) =>
    form.minStock.trim() === '' ? 0 : (typedWhole(form.minStock) ?? form.minStock.trim()),
  tracksExpiry: (form) => form.tracksExpiry,
  expiryAlertDays: (form) => (form.tracksExpiry ? form.expiryAlertDays.trim() : ''),
  active: (form) => form.active,
};

/** Nada foi mudado na tela? (Digitar e voltar ao que era também conta como nada.) */
export function sameProductForm(a: ProductForm, b: ProductForm): boolean {
  const rows = (form: ProductForm): string[] =>
    form.codes
      .filter((row) => !isBlank(row))
      .map(rowKey)
      .sort();
  return sameFields(a, b, READERS) && rows(a).join() === rows(b).join();
}

export interface ProductMerge {
  form: ProductForm;
  /** O que só mudou em outro lugar e entrou, em palavras. */
  taken: string[];
  /** O que mudou nos dois lugares, com o valor gravado agora. */
  clashes: string[];
}

/** Junta os códigos: cada um é uma linha, achada pelo próprio código. */
function mergeCodes(
  opened: readonly CodeRow[],
  typed: readonly CodeRow[],
  current: readonly CodeRow[],
): { rows: CodeRow[]; taken: boolean; clash: boolean } {
  const byCode = (rows: readonly CodeRow[]): Map<string, CodeRow> =>
    new Map(rows.map((row) => [normalizeCode(row.code), row]));
  const same = (a: CodeRow, b: CodeRow): boolean => rowKey(a) === rowKey(b);
  const before = byCode(opened);
  const here = byCode(typed);
  const now = byCode(current);
  const rows: CodeRow[] = [];
  let taken = false;
  let clash = false;
  for (const row of typed) {
    const code = normalizeCode(row.code);
    const was = code === '' ? undefined : before.get(code);
    const is = code === '' ? undefined : now.get(code);
    const touched = was === undefined || !same(row, was);
    if (is === undefined && was !== undefined && !touched) {
      taken = true; // tirado em outro lugar
    } else if (is !== undefined && !touched && !same(is, row)) {
      rows.push({ ...is, key: row.key });
      taken = true;
    } else {
      rows.push(row);
      const elsewhere = is === undefined ? was !== undefined : was === undefined || !same(is, was);
      if (elsewhere && (is === undefined || !same(is, row))) clash = true;
    }
  }
  for (const row of current) {
    const code = normalizeCode(row.code);
    if (here.has(code)) continue;
    const was = before.get(code);
    if (was === undefined) {
      rows.push(row);
      taken = true;
    } else if (!same(row, was)) {
      clash = true; // tirado aqui, mudado lá
    }
  }
  return { rows, taken, clash };
}

/** Junta o que está na tela com o produto como está gravado agora. */
export function mergeProductForm(
  opened: ProductForm,
  typed: ProductForm,
  current: Product,
): ProductMerge {
  const saved = formFromProduct(current);
  const fields = mergeFields(opened, typed, saved, READERS);
  const codes = mergeCodes(opened.codes, typed.codes, saved.codes);
  const words: Readonly<Record<SimpleField, string>> = {
    name: `nome (agora ${current.name})`,
    price: `preço (agora ${formatBRL(current.priceCents)})`,
    cost: `custo (agora R$\u00a0${formatUnitCostNumber(current.refCost)})`,
    categoryId: `categoria (agora ${current.categoryName ?? 'sem categoria'})`,
    minStock: 'aviso de acabando',
    tracksExpiry: 'validade',
    expiryAlertDays: 'aviso de validade',
    active: current.active ? 'voltou para a linha' : 'fora de linha',
  };
  return {
    form: { ...fields.form, codes: codes.rows },
    taken: [...fields.taken.map((field) => words[field]), ...(codes.taken ? ['códigos'] : [])],
    clashes: [...fields.clashes.map((field) => words[field]), ...(codes.clash ? ['códigos'] : [])],
  };
}

/** `field`: o campo com o problema, para levar o cursor até ele. */
export type BuildResult =
  { ok: true; input: ProductInputBody } | { ok: false; error: string; field: string };

type Refusal = Extract<BuildResult, { ok: false }>;

function fail(error: string, field: string): Refusal {
  return { ok: false, error, field };
}

/** O nome do campo de uma linha de código. */
export function codeField(row: CodeRow, field: 'code' | 'units' | 'ownPrice'): string {
  return `${field}-${String(row.key)}`;
}

function buildCode(row: CodeRow): CodeInputBody | Refusal {
  const shown = row.code.trim();
  const refuse = (text: string, field: 'units' | 'ownPrice'): Refusal =>
    fail(`Código ${shown}: ${text}`, codeField(row, field));
  if (row.units.trim() === '') return refuse('digite quantas unidades ele tem.', 'units');
  const units = typedWhole(row.units);
  if (units === null || units < 1 || units * MILLI_PER_UNIT > MAX_PACK_FACTOR_MILLI) {
    const most = formatQuantity(MAX_PACK_FACTOR_MILLI);
    return refuse(`a embalagem tem de 1 a ${most} unidades.`, 'units');
  }
  let ownPriceCents: number | null = null;
  if (row.ownPrice.trim() !== '') {
    if (units === 1) {
      return refuse('preço próprio só para embalagem com mais de uma unidade.', 'ownPrice');
    }
    const problem = moneyProblem(
      'o preço da embalagem',
      row.ownPrice,
      'O preço da embalagem é maior que zero.',
      MAX_PRICE_CENTS,
    );
    if (problem !== null) return refuse(midSentence(problem), 'ownPrice');
    ownPriceCents = parseBRL(row.ownPrice);
  }
  const label = row.label.trim().replace(/\s+/g, ' ');
  return {
    code: shown,
    factorMilli: units * MILLI_PER_UNIT,
    label: label === '' ? null : label,
    ownPriceCents,
  };
}

/** O custo como foi digitado: até 4 casas, até o mesmo limite do preço. */
function costProblem(text: string): string | null {
  const typed = text.trim();
  if (typed === '' || parseUnitCost(typed) !== null) return null;
  return isTooMuchMoney(typed)
    ? `O custo vai até ${formatBRL(MAX_PRICE_CENTS)}.`
    : `Não entendi o custo "${typed}". Use até 4 casas (ex.: 2,0833).`;
}

/** Embalagem preenchida sem o código dela. */
function missingCode(row: CodeRow): string {
  const label = row.label.trim();
  const units = typedWhole(row.units);
  const which =
    label !== ''
      ? ` "${label}"`
      : units === null
        ? ''
        : ` de ${count(units, 'unidade', 'unidades')}`;
  return `Falta o código da embalagem${which}: passe o leitor nela, ou tire a linha.`;
}

/** Confere o formulário e monta o produto para a API. Linhas de código vazias são ignoradas. */
export function buildProductInput(form: ProductForm): BuildResult {
  if (form.name.trim() === '') return fail('Informe o nome do produto.', 'name');
  const noPrice = moneyProblem(
    'o preço',
    form.price,
    'Informe o preço de venda (ex.: 6,50).',
    MAX_PRICE_CENTS,
  );
  if (noPrice !== null) return fail(noPrice, 'price');
  const noCost = costProblem(form.cost);
  if (noCost !== null) return fail(noCost, 'cost');
  const minStock = form.minStock.trim() === '' ? 0 : typedWhole(form.minStock);
  if (minStock === null) {
    const rule = isTooBig(form.minStock)
      ? `vai até ${formatQuantity(MAX_TYPED_WHOLE * MILLI_PER_UNIT)} unidades`
      : 'é um número inteiro';
    return fail(`"Avisar quando restar menos de" ${rule}.`, 'minStock');
  }
  let expiryAlertDays: number | null = null;
  if (form.tracksExpiry && form.expiryAlertDays.trim() !== '') {
    expiryAlertDays = typedWhole(form.expiryAlertDays);
    if (
      expiryAlertDays === null ||
      expiryAlertDays < 1 ||
      expiryAlertDays > MAX_EXPIRY_ALERT_DAYS
    ) {
      return fail(
        `O aviso de validade vai de 1 a ${String(MAX_EXPIRY_ALERT_DAYS)} dias antes.`,
        'expiryAlertDays',
      );
    }
  }
  const codes: CodeInputBody[] = [];
  for (const row of form.codes) {
    if (isBlank(row)) continue;
    // A linha sumia calada, e a tela dizia "Salvo.".
    if (row.code.trim() === '') return fail(missingCode(row), codeField(row, 'code'));
    const built = buildCode(row);
    if ('ok' in built) return built;
    codes.push(built);
  }
  return {
    ok: true,
    input: {
      name: form.name,
      categoryId: form.categoryId === '' ? null : Number(form.categoryId),
      priceCents: parseBRL(form.price) ?? 0,
      refCost: parseUnitCost(form.cost) ?? 0,
      minStockMilli: minStock * MILLI_PER_UNIT,
      tracksExpiry: form.tracksExpiry,
      expiryAlertDays,
      active: form.active,
      codes,
    },
  };
}

/**
 * O lucro por unidade com o que está digitado agora: "Lucro de R$ 3,78 por unidade (54%)".
 * Sem custo não há como dizer; `null` se o preço ou o custo ainda não valem.
 */
export function profitHint(form: ProductForm): { text: string; loss: boolean } | null {
  const price = parseBRL(form.price);
  const cost = form.cost.trim() === '' ? 0 : parseUnitCost(form.cost);
  if (price === null || price <= 0 || price > MAX_PRICE_CENTS || cost === null) return null;
  if (cost === 0) return { text: 'Digite o custo para ver o lucro.', loss: false };
  // O custo tem duas casas a mais que o preço.
  const profit = divideRoundHalfUp(price * 100 - cost, 100);
  if (price * 100 < cost) {
    return { text: `Abaixo do custo: perde ${formatBRL(-profit)} por unidade.`, loss: true };
  }
  return {
    text: `Lucro de ${formatBRL(profit)} por unidade (${profitPercent(price, cost)}).`,
    loss: false,
  };
}

export interface CodeHint {
  /** Problema que impede salvar. */
  error: string | null;
  /** Fora do padrão: salva só com confirmação. */
  warning: string | null;
}

export function codeHint(code: string): CodeHint {
  if (code.trim() === '') return { error: null, warning: null };
  const checked = checkCode(code);
  if (!checked.ok) return { error: checked.message, warning: null };
  return { error: null, warning: checked.warning };
}

/** O preço que o fardo vai ter, para mostrar ao lado do campo; a unidade usa o do produto. */
export function packPriceHint(form: ProductForm, row: CodeRow): string {
  const price = parseBRL(form.price);
  const units = typedWhole(row.units);
  if (price === null || units === null || units < 2) return '';
  if (units * MILLI_PER_UNIT > MAX_PACK_FACTOR_MILLI) return '';
  const own = row.ownPrice.trim() === '' ? null : parseBRL(row.ownPrice);
  if (own !== null) {
    return `Sai ${formatBRL(divideRoundHalfUp(own, units))} a unidade.`;
  }
  return `Em branco: ${formatBRL(packPriceCents(price, units * MILLI_PER_UNIT, null))} (${String(units)} × o preço).`;
}

const PRICE_FIELD_LABELS: Readonly<Record<PriceChange['field'], string>> = {
  price: 'Preço de venda',
  cost: 'Custo',
  pack_price: 'Preço da embalagem',
};

/** Uma linha do histórico de preço em texto: o quê, de quanto, para quanto. */
export function describePriceChange(change: PriceChange): {
  what: string;
  from: string;
  to: string;
} {
  const format = (value: number | null): string => {
    if (value === null) return change.field === 'pack_price' ? 'sem preço próprio' : '—';
    return change.field === 'cost' ? `R$\u00a0${formatUnitCostNumber(value)}` : formatBRL(value);
  };
  return {
    what:
      change.code === null
        ? PRICE_FIELD_LABELS[change.field]
        : `${PRICE_FIELD_LABELS[change.field]} ${change.code}`,
    from: format(change.oldValue),
    to: format(change.newValue),
  };
}
