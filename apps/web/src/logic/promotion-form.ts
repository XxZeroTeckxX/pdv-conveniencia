// Formulário do combo: nome, preço, ativo ou não e os itens. Cada item tem
// a quantidade em unidades e um ou mais produtos que servem ("qualquer um destes"). A tela
// mostra quanto os itens sairiam sem o combo, pelos preços de hoje, e avisa quando o preço
// do combo não dá desconto (aí ele não é aplicado).
import {
  comboNormalPriceRange,
  comboProblem,
  formatBRL,
  formatCentsNumber,
  MAX_GROUP_UNITS,
  MAX_PRICE_CENTS,
  MAX_PROMOTION_GROUPS,
  MILLI_PER_UNIT,
  parseBRL,
} from '@pdv/domain';
import type { ComboBody, PromotionView } from '../api/types.ts';
import { mergeFields, sameFields, type FieldReaders } from './form-merge.ts';
import { moneyProblem, typedWhole } from './typed-number.ts';

export interface ComboProduct {
  id: number;
  name: string;
  priceCents: number;
  active: boolean;
}

export interface ComboGroupForm {
  key: number;
  units: string;
  products: ComboProduct[];
}

export interface ComboForm {
  name: string;
  price: string;
  active: boolean;
  groups: ComboGroupForm[];
}

function newGroup(groups: readonly ComboGroupForm[]): ComboGroupForm {
  return {
    key: Math.max(0, ...groups.map((group) => group.key)) + 1,
    units: '1',
    products: [],
  };
}

export function emptyComboForm(): ComboForm {
  return { name: '', price: '', active: true, groups: [newGroup([])] };
}

export function comboFormFrom(view: PromotionView): ComboForm {
  return {
    name: view.name,
    price: formatCentsNumber(view.priceCents),
    active: view.active,
    groups: view.groups.map((group, index) => ({
      key: index + 1,
      units: String(group.qtyMilli / MILLI_PER_UNIT),
      products: group.products,
    })),
  };
}

export function addGroup(form: ComboForm): ComboForm {
  if (form.groups.length >= MAX_PROMOTION_GROUPS) return form;
  return { ...form, groups: [...form.groups, newGroup(form.groups)] };
}

export function removeGroup(form: ComboForm, key: number): ComboForm {
  if (form.groups.length <= 1) return form;
  return { ...form, groups: form.groups.filter((group) => group.key !== key) };
}

function changeGroup(
  form: ComboForm,
  key: number,
  change: (group: ComboGroupForm) => ComboGroupForm,
): ComboForm {
  return {
    ...form,
    groups: form.groups.map((group) => (group.key === key ? change(group) : group)),
  };
}

export function setGroupUnits(form: ComboForm, key: number, units: string): ComboForm {
  return changeGroup(form, key, (group) => ({ ...group, units }));
}

/** Põe o produto no item; se já está nele, nada muda. */
export function addGroupProduct(form: ComboForm, key: number, product: ComboProduct): ComboForm {
  return changeGroup(form, key, (group) =>
    group.products.some((item) => item.id === product.id)
      ? group
      : { ...group, products: [...group.products, product] },
  );
}

export function removeGroupProduct(form: ComboForm, key: number, productId: number): ComboForm {
  return changeGroup(form, key, (group) => ({
    ...group,
    products: group.products.filter((item) => item.id !== productId),
  }));
}

const READERS: FieldReaders<ComboForm, keyof ComboForm> = {
  name: (form) => form.name.trim().replace(/\s+/g, ' '),
  price: (form) => parseBRL(form.price) ?? form.price.trim(),
  active: (form) => form.active,
  groups: (form) =>
    JSON.stringify(
      form.groups.map((group) => [
        group.units.trim(),
        group.products.map((product) => product.id).sort((a, b) => a - b),
      ]),
    ),
};

/** Nada foi mudado na tela? */
export function sameComboForm(a: ComboForm, b: ComboForm): boolean {
  return sameFields(a, b, READERS);
}

/** Junta o que está na tela com o combo como está gravado agora. */
export function mergeComboForm(
  opened: ComboForm,
  typed: ComboForm,
  current: PromotionView,
): { form: ComboForm; taken: string[]; clashes: string[] } {
  const words: Readonly<Record<keyof ComboForm, string>> = {
    name: `nome (agora ${current.name})`,
    price: `preço (agora ${formatBRL(current.priceCents)})`,
    active: current.active ? 'agora está valendo' : 'não está mais valendo',
    groups: `itens (agora ${comboItemsText(current.groups)})`,
  };
  const { form, taken, clashes } = mergeFields(opened, typed, comboFormFrom(current), READERS);
  return {
    form,
    taken: taken.map((field) => words[field]),
    clashes: clashes.map((field) => words[field]),
  };
}

/** Quantas unidades o item pede; `null` se não vale. */
function groupUnits(group: ComboGroupForm): number | null {
  const units = typedWhole(group.units);
  return units === null || units < 1 || units > MAX_GROUP_UNITS ? null : units;
}

/** O nome do campo de um item: a quantidade ou a procura do produto. */
export function groupField(group: ComboGroupForm, field: 'units' | 'search'): string {
  return `${field}-${String(group.key)}`;
}

/** `field`: o campo com o problema, para levar o cursor até ele; `null` se é do combo todo. */
export type ComboBuild =
  { ok: true; body: ComboBody } | { ok: false; error: string; field: string | null };

/** Confere o formulário como o servidor confere (mesmas regras do domínio). */
export function buildCombo(form: ComboForm): ComboBuild {
  const fail = (error: string, field: string | null): ComboBuild => ({ ok: false, error, field });
  if (form.name.trim() === '') return fail('Informe o nome do combo.', 'name');
  const noPrice = moneyProblem(
    'o preço',
    form.price,
    'Informe o preço do combo (ex.: 18,00).',
    MAX_PRICE_CENTS,
  );
  if (noPrice !== null) return fail(noPrice, 'price');
  const groups: ComboBody['groups'] = [];
  for (const [index, group] of form.groups.entries()) {
    const where = `Item ${String(index + 1)}`;
    const units = groupUnits(group);
    if (units === null) {
      const text = `${where}: a quantidade vai de 1 a ${String(MAX_GROUP_UNITS)}.`;
      return fail(text, groupField(group, 'units'));
    }
    if (group.products.length === 0) {
      return fail(`${where}: escolha pelo menos um produto.`, groupField(group, 'search'));
    }
    groups.push({
      qtyMilli: units * MILLI_PER_UNIT,
      productIds: group.products.map((product) => product.id),
    });
  }
  const priceCents = parseBRL(form.price) ?? 0;
  const body: ComboBody = { name: form.name.trim(), priceCents, active: form.active, groups };
  const problem = comboProblem(body);
  return problem === null ? { ok: true, body } : fail(problem, null);
}

export interface ComboPreview {
  /** Quanto dá comprando separado: "R$ 21,00" ou "R$ 21,00 a R$ 21,50". */
  separate: string;
  /** Quanto o cliente economiza; `null` sem preço do combo ou sem desconto nenhum. */
  saving: string | null;
  warning: string | null;
}

export function priceRange(min: number, max: number): string {
  return min === max ? formatBRL(min) : `${formatBRL(min)} a ${formatBRL(max)}`;
}

/**
 * Quanto os itens sairiam sem o combo pelos preços de hoje (do item mais barato ao mais
 * caro que serve) e o desconto; `null` enquanto falta algum item.
 */
export function comboPreview(form: ComboForm): ComboPreview | null {
  if (form.groups.some((group) => group.products.length === 0 || groupUnits(group) === null)) {
    return null;
  }
  const prices = new Map(
    form.groups.flatMap((group) =>
      group.products.map((product) => [product.id, product.priceCents]),
    ),
  );
  const range = comboNormalPriceRange(
    form.groups.map((group) => ({
      qtyMilli: (groupUnits(group) ?? 0) * MILLI_PER_UNIT,
      productIds: group.products.map((product) => product.id),
    })),
    (id) => prices.get(id) ?? null,
  );
  if (range === null || range.maxCents === 0) return null;
  const separate = priceRange(range.minCents, range.maxCents);
  const price = parseBRL(form.price);
  if (price === null || price <= 0) return { separate, saving: null, warning: null };
  if (price >= range.maxCents) {
    return {
      separate,
      saving: null,
      warning: 'Por esse preço o combo não dá desconto: ele não entra na venda.',
    };
  }
  if (price >= range.minCents) {
    return {
      separate,
      saving: `até ${formatBRL(range.maxCents - price)}`,
      warning: 'Com os produtos mais baratos o combo não dá desconto: aí ele não entra na venda.',
    };
  }
  return {
    separate,
    saving: priceRange(range.minCents - price, range.maxCents - price),
    warning: null,
  };
}

/**
 * O que impede o combo de entrar na venda: um item em que tudo está fora de linha. Na lista,
 * ele aparecia como se valesse. `null` se nada impede.
 */
export function comboStopped(groups: PromotionView['groups']): string | null {
  const stopped = groups.find((group) => group.products.every((product) => !product.active));
  if (stopped === undefined) return null;
  const names = stopped.products.map((product) => product.name).join(', ');
  const verb = stopped.products.length === 1 ? 'está' : 'estão';
  return `Não entra na venda: ${names} ${verb} fora de linha.`;
}

/** "2 Coca-Cola Lata + 1 Salgadinho ou Batata", para a lista. */
export function comboItemsText(groups: PromotionView['groups']): string {
  return groups
    .map(
      (group) =>
        `${String(group.qtyMilli / MILLI_PER_UNIT)} ` +
        group.products.map((product) => product.name).join(' ou '),
    )
    .join(' + ');
}
