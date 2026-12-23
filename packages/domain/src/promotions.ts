// Ofertas. Hoje há um tipo, o combo: grupos de
// itens, cada um com uma quantidade e um ou mais produtos que servem ("qualquer um
// destes"), por um preço fechado. O motor escolhe a combinação de aplicações que dá o
// menor total para o cliente, sem usar a mesma unidade duas vezes, e rateia o desconto
// entre os itens pelo preço cheio (maior resto: a soma fecha no centavo). Mesmo código no
// caixa e no servidor: o resultado é sempre o mesmo.
//
// Para um tipo novo, basta uma regra em PROMOTION_RULES que transforme a oferta num padrão
// (grupos de unidades que uma aplicação consome e quanto o cliente paga por ela).
import { z } from 'zod';
import { assertSafeInteger, multiplySafe } from './integers.ts';
import { sumCents, type Cents } from './money.ts';
import { MAX_PRICE_CENTS } from './products.ts';
import { MILLI_PER_UNIT, type QtyMilli } from './quantity.ts';
import { searchKey } from './search.ts';
import { UnitAssignment } from './unit-assignment.ts';

export const PROMOTION_TYPES = ['combo'] as const;
export type PromotionType = (typeof PROMOTION_TYPES)[number];

export const PROMOTION_NAME_MAX_LENGTH = 60;
export const MAX_PROMOTION_GROUPS = 10;
export const MAX_GROUP_PRODUCTS = 50;
/** Unidades de um grupo numa aplicação do combo. */
export const MAX_GROUP_UNITS = 99;

/**
 * Teto de passos da busca exata (cada passo é uma busca de caminho), pela quantidade de combos
 * que disputam os mesmos produtos. É de passos, e não de tempo: o caixa e o
 * servidor chegam sempre à mesma resposta. Com poucos combos, que é o caso da loja, a busca é
 * folgada e acha o menor total também na compra de festa; com muitos, cada passo custa
 * mais, e o teto protege a resposta do caixa.
 */
export function maxSearchSteps(combos: number): number {
  if (combos <= 6) return 30_000;
  if (combos <= 12) return 10_000;
  return combos <= 25 ? 2000 : 400;
}

export const comboParamsSchema = z.object({ priceCents: z.number().int() }).strict();
export type ComboParams = z.infer<typeof comboParamsSchema>;

export interface PromotionGroup {
  /** Unidades do grupo numa aplicação, em milésimos (2 un = 2000). */
  qtyMilli: QtyMilli;
  /** Produtos que servem para o grupo ("qualquer um destes"). */
  productIds: number[];
}

export interface Promotion {
  id: number;
  type: PromotionType;
  name: string;
  active: boolean;
  params: ComboParams;
  groups: PromotionGroup[];
}

// ---------------------------------------------------------------------------------------
// Cadastro

export interface ComboInput {
  name: string;
  priceCents: number;
  groups: PromotionGroup[];
}

/** Confere o combo e devolve o problema, ou `null`. */
export function comboProblem(input: ComboInput): string | null {
  const name = input.name.trim();
  if (name === '') return 'Informe o nome do combo.';
  if (name.length > PROMOTION_NAME_MAX_LENGTH) {
    return `O nome passa de ${String(PROMOTION_NAME_MAX_LENGTH)} caracteres.`;
  }
  if (
    !Number.isSafeInteger(input.priceCents) ||
    input.priceCents < 1 ||
    input.priceCents > MAX_PRICE_CENTS
  ) {
    return 'Informe o preço do combo (de R$ 0,01 a R$ 100.000,00).';
  }
  if (input.groups.length === 0) return 'O combo precisa de pelo menos um item.';
  if (input.groups.length > MAX_PROMOTION_GROUPS) {
    return `O combo passa de ${String(MAX_PROMOTION_GROUPS)} itens.`;
  }
  let units = 0;
  for (const [index, group] of input.groups.entries()) {
    const where = `Item ${String(index + 1)}`;
    if (
      !Number.isSafeInteger(group.qtyMilli) ||
      group.qtyMilli % MILLI_PER_UNIT !== 0 ||
      group.qtyMilli < MILLI_PER_UNIT ||
      group.qtyMilli > MAX_GROUP_UNITS * MILLI_PER_UNIT
    ) {
      return `${where}: quantidade de 1 a ${String(MAX_GROUP_UNITS)} unidades.`;
    }
    if (group.productIds.length === 0) return `${where}: escolha pelo menos um produto.`;
    if (group.productIds.length > MAX_GROUP_PRODUCTS) {
      return `${where}: no máximo ${String(MAX_GROUP_PRODUCTS)} produtos.`;
    }
    if (new Set(group.productIds).size !== group.productIds.length) {
      return `${where}: o mesmo produto aparece duas vezes.`;
    }
    units += group.qtyMilli / MILLI_PER_UNIT;
  }
  if (units < 2) {
    // Dois produtos lidos no mesmo item: "qualquer um serve". A pessoa queria um de cada.
    return (input.groups[0]?.productIds.length ?? 0) > 1
      ? 'Este combo tem um item só, e qualquer um dos produtos dele serve. Para vender um de cada, ' +
          'tire um deles, clique em "Adicionar item" e ponha lá.'
      : 'O combo precisa de pelo menos duas unidades: aumente a quantidade ou adicione outro item.';
  }
  return null;
}

/** Nome guardado para comparar sem acento nem maiúsculas. */
export function promotionNameKey(name: string): string {
  return searchKey(name);
}

/**
 * Quanto o combo sairia sem desconto, pelos preços de hoje: do mais barato ao mais caro
 * que cabe em cada grupo. `null` se algum produto não tem preço conhecido.
 */
export function comboNormalPriceRange(
  groups: readonly PromotionGroup[],
  unitPriceOf: (productId: number) => Cents | null,
): { minCents: Cents; maxCents: Cents } | null {
  let min = 0;
  let max = 0;
  for (const group of groups) {
    const prices = group.productIds.map(unitPriceOf);
    if (prices.some((price) => price === null) || prices.length === 0) return null;
    const known = prices as Cents[];
    const units = group.qtyMilli / MILLI_PER_UNIT;
    min += multiplySafe(Math.min(...known), units);
    max += multiplySafe(Math.max(...known), units);
  }
  return { minCents: min, maxCents: max };
}

// ---------------------------------------------------------------------------------------
// Regras: cada tipo vira um padrão (o que uma aplicação consome e o que o cliente paga)

interface Pattern {
  promotion: Promotion;
  /** Grupos em unidades inteiras, só com os produtos que estão no carrinho. */
  groups: { units: number; productIds: number[] }[];
  /** O que o cliente paga por uma aplicação. */
  priceCents: Cents;
}

interface PromotionRule {
  pattern: (promotion: Promotion) => Omit<Pattern, 'groups'> | null;
}

export const PROMOTION_RULES: Readonly<Record<PromotionType, PromotionRule>> = {
  combo: {
    pattern: (promotion) => {
      const params = comboParamsSchema.safeParse(promotion.params);
      if (!params.success) return null;
      return { promotion, priceCents: params.data.priceCents };
    },
  },
};

// ---------------------------------------------------------------------------------------
// Motor

/** Uma linha do carrinho, como o motor vê. */
export interface PromoLine {
  productId: number;
  /** Unidades do produto na linha, em milésimos (fardo de 12 = 12000). */
  qtyMilli: QtyMilli;
  /** Preço de uma unidade do produto, em centavos. */
  unitPriceCents: Cents;
  /** Entra em combo? Fardo com preço próprio não entra. */
  eligible: boolean;
}

export interface AppliedPromotion {
  promotionId: number;
  name: string;
  /** Quantas vezes o combo foi aplicado. */
  times: number;
  discountCents: Cents;
  /** De quais linhas saíram as unidades e quanto do desconto ficou em cada uma. */
  slices: { lineIndex: number; qtyMilli: QtyMilli; discountCents: Cents }[];
}

export interface PromotionResult {
  applications: AppliedPromotion[];
  discountCents: Cents;
  /** Desconto de cada linha do carrinho (mesma ordem). */
  lineDiscounts: Cents[];
  /** A busca parou no teto de avaliações (fica a melhor encontrada até ali). */
  truncated: boolean;
}

interface Pool {
  units: Map<number, number>;
  prices: Map<number, Cents>;
}

function buildPool(lines: readonly PromoLine[]): Pool {
  const units = new Map<number, number>();
  const prices = new Map<number, Cents>();
  for (const line of lines) {
    if (!line.eligible) continue;
    const whole = Math.floor(line.qtyMilli / MILLI_PER_UNIT);
    if (whole <= 0) continue;
    units.set(line.productId, (units.get(line.productId) ?? 0) + whole);
    if (!prices.has(line.productId)) prices.set(line.productId, line.unitPriceCents);
  }
  return { units, prices };
}

/** Combos que disputam algum produto ficam juntos; os outros se resolvem à parte. */
function splitComponents(patterns: readonly Pattern[]): Pattern[][] {
  const parent = new Map<number, number>();
  const find = (id: number): number => {
    let root = id;
    while ((parent.get(root) ?? root) !== root) root = parent.get(root) ?? root;
    parent.set(id, root);
    return root;
  };
  for (const pattern of patterns) {
    const ids = pattern.groups.flatMap((group) => group.productIds);
    const first = find(ids[0] ?? 0);
    for (const id of ids) {
      const root = find(id);
      if (root !== first) parent.set(root, first);
    }
  }
  const byRoot = new Map<number, Pattern[]>();
  for (const pattern of patterns) {
    const root = find(pattern.groups[0]?.productIds[0] ?? 0);
    const list = byRoot.get(root);
    if (list === undefined) byRoot.set(root, [pattern]);
    else list.push(pattern);
  }
  return [...byRoot.values()];
}

interface Solved {
  /** Vezes de cada combo do componente (mesma ordem). */
  counts: number[];
  /** Unidades de cada produto (id) que cada combo usa. */
  used: Map<number, number>[];
  truncated: boolean;
}

/** a > b na ordem dos combos (mais vezes do combo cadastrado primeiro). */
function lexGreater(a: readonly number[], b: readonly number[], length = a.length): boolean {
  for (let i = 0; i < length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * Melhor combinação de um componente: ponto de partida guloso (o combo que mais desconta a
 * cada vez) e depois a busca exata, com poda pelo limite otimista, até `maxSteps` passos.
 */
function solveComponent(patterns: readonly Pattern[], pool: Pool, maxSteps: number): Solved {
  const productIds = [...new Set(patterns.flatMap((p) => p.groups.flatMap((g) => g.productIds)))]
    .map((id) => ({ id, price: pool.prices.get(id) ?? 0 }))
    .sort((a, b) => b.price - a.price || a.id - b.id)
    .map((item) => item.id);
  const indexOf = new Map(productIds.map((id, index) => [id, index]));
  const assignment = new UnitAssignment(
    productIds.map((id) => pool.prices.get(id) ?? 0),
    productIds.map((id) => pool.units.get(id) ?? 0),
    patterns.map((pattern) =>
      pattern.groups.map((group) => ({
        units: group.units,
        products: group.productIds.map((id) => indexOf.get(id) ?? 0),
      })),
    ),
  );
  const n = patterns.length;
  const price = patterns.map((pattern) => pattern.priceCents);
  const size = patterns.map((pattern) => pattern.groups.reduce((sum, g) => sum + g.units, 0));
  const totalUnits = productIds.reduce((sum, id) => sum + (pool.units.get(id) ?? 0), 0);

  // Cada combo sozinho: melhor desconto de uma aplicação e quantas vezes cabe.
  const bestEach = patterns.map(() => 0);
  const maxTimes = patterns.map(() => 0);
  for (let i = 0; i < n; i += 1) {
    if (!assignment.add(i)) continue;
    bestEach[i] = assignment.value - (price[i] ?? 0);
    if ((bestEach[i] ?? 0) > 0) {
      let times = 1;
      while (assignment.add(i)) times += 1;
      maxTimes[i] = times;
    }
    assignment.undo(0);
  }

  // Ponto de partida guloso, com reavaliação preguiçosa: o desconto de cada combo
  // calculado antes só pode cair conforme as unidades vão sendo usadas.
  const greedy = patterns.map(() => 0);
  const gain = bestEach.map((value, i) => ((maxTimes[i] ?? 0) > 0 ? value : 0));
  const freshAt = patterns.map(() => -1);
  let applied = 0;
  for (;;) {
    let top = -1;
    let second = 0;
    for (let i = 0; i < n; i += 1) {
      const value = (greedy[i] ?? 0) < (maxTimes[i] ?? 0) ? (gain[i] ?? 0) : 0;
      if (value <= 0) continue;
      if (top === -1 || value > (gain[top] ?? 0)) {
        if (top !== -1) second = Math.max(second, gain[top] ?? 0);
        top = i;
      } else {
        second = Math.max(second, value);
      }
    }
    if (top === -1) break;
    const mark = assignment.mark();
    const before = assignment.value;
    if (!assignment.add(top)) {
      gain[top] = 0;
      continue;
    }
    const value = assignment.value - before - (price[top] ?? 0);
    if (value > 0 && (freshAt[top] === applied || value >= second)) {
      greedy[top] = (greedy[top] ?? 0) + 1;
      gain[top] = value;
      applied += 1;
    } else {
      assignment.undo(mark);
      gain[top] = value;
      freshAt[top] = applied;
    }
  }
  let best = {
    discount: assignment.value - greedy.reduce((sum, t, i) => sum + t * (price[i] ?? 0), 0),
    counts: greedy,
  };
  assignment.undo(0);

  // Busca exata a partir do ponto de partida. Limite otimista do que falta: mochila
  // fracionária com as unidades que sobram (cada aplicação usa `size` unidades e desconta
  // no máximo `bestEach`).
  const order = patterns.map((_, i) => i).filter((i) => (maxTimes[i] ?? 0) > 0);
  const byDensity = [...order].sort(
    (a, b) => (bestEach[b] ?? 0) * (size[a] ?? 1) - (bestEach[a] ?? 0) * (size[b] ?? 1) || a - b,
  );
  const position = new Map(order.map((i, pos) => [i, pos]));
  const optimistic = (from: number, unitsLeft: number): number => {
    let total = 0;
    let left = unitsLeft;
    for (const i of byDensity) {
      if ((position.get(i) ?? 0) < from || left <= 0) continue;
      const units = size[i] ?? 1;
      const whole = Math.min(maxTimes[i] ?? 0, Math.floor(left / units));
      total += whole * (bestEach[i] ?? 0);
      left -= whole * units;
      if (whole < (maxTimes[i] ?? 0) && left > 0) {
        total += Math.floor((left * (bestEach[i] ?? 0)) / units);
        left = 0;
      }
    }
    return total;
  };
  const counts = patterns.map(() => 0);
  const startSteps = assignment.steps;
  let truncated = false;
  let paid = 0;
  let unitsUsed = 0;

  const search = (pos: number): void => {
    if (pos === order.length) {
      const discount = assignment.value - paid;
      if (
        discount > best.discount ||
        (discount === best.discount && lexGreater(counts, best.counts))
      ) {
        best = { discount, counts: [...counts] };
      }
      return;
    }
    const i = order[pos] ?? 0;
    const marks = [assignment.mark()];
    // Só até onde o limite otimista ainda pode alcançar a melhor.
    let useful = maxTimes[i] ?? 0;
    const now = assignment.value - paid;
    while (
      useful > 0 &&
      now +
        useful * (bestEach[i] ?? 0) +
        optimistic(pos + 1, totalUnits - unitsUsed - useful * (size[i] ?? 0)) <
        best.discount
    ) {
      useful -= 1;
    }
    for (let t = 0; t < useful; t += 1) {
      if (assignment.steps - startSteps >= maxSteps) {
        truncated = true;
        break;
      }
      if (!assignment.add(i)) break;
      marks.push(assignment.mark());
    }
    for (let t = marks.length - 1; t >= 0 && !truncated; t -= 1) {
      assignment.undo(marks[t] ?? 0);
      counts[i] = t;
      const discount = assignment.value - paid - t * (price[i] ?? 0);
      const unitsLeft = totalUnits - unitsUsed - t * (size[i] ?? 0);
      const bound = discount + optimistic(pos + 1, unitsLeft);
      if (bound < best.discount) continue;
      if (bound === best.discount && lexGreater(best.counts, counts, i + 1)) continue;
      paid += t * (price[i] ?? 0);
      unitsUsed += t * (size[i] ?? 0);
      search(pos + 1);
      paid -= t * (price[i] ?? 0);
      unitsUsed -= t * (size[i] ?? 0);
    }
    counts[i] = 0;
    assignment.undo(marks[0] ?? 0);
  };
  search(0);

  // A distribuição final, sempre na mesma ordem. Combo que ficou sem desconto (empate) sai,
  // e as unidades se redistribuem.
  const final = [...best.counts];
  for (;;) {
    assignment.undo(0);
    for (let i = 0; i < n; i += 1) {
      if ((final[i] ?? 0) > 0 && !assignment.add(i, final[i])) {
        throw new Error('Combinação de combos que não cabe no carrinho');
      }
    }
    const zero = final.findIndex((times, i) => {
      if (times === 0) return false;
      let value = 0;
      for (const [product, units] of assignment.usedBy(i)) {
        value += units * (pool.prices.get(productIds[product] ?? 0) ?? 0);
      }
      return value - times * (price[i] ?? 0) <= 0;
    });
    if (zero === -1) break;
    final[zero] = 0;
  }
  const used = patterns.map((_, i) => {
    const byId = new Map<number, number>();
    for (const [product, units] of assignment.usedBy(i)) {
      byId.set(productIds[product] ?? 0, units);
    }
    return byId;
  });
  return { counts: final, used, truncated };
}

/** Divide `total` pelos pesos, pelo maior resto (a soma fecha exata; empate: o primeiro). */
export function apportion(total: Cents, weights: readonly number[]): Cents[] {
  assertSafeInteger(total, 'Total');
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (sum <= 0) return weights.map(() => 0);
  const shares = weights.map((weight) => Math.floor(multiplySafe(total, weight) / sum));
  let rest = total - shares.reduce((acc, share) => acc + share, 0);
  const order = weights
    .map((weight, index) => ({ index, remainder: multiplySafe(total, weight) % sum }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (rest <= 0) break;
    shares[index] = (shares[index] ?? 0) + 1;
    rest -= 1;
  }
  return shares;
}

/**
 * Aplica as ofertas ativas ao carrinho: a combinação que dá o maior desconto (o menor
 * total para o cliente). No empate, a que aplica mais vezes os combos cadastrados primeiro
 * (menor id). Resultado sempre igual para o mesmo carrinho e as mesmas ofertas. Num caso
 * patológico, a busca para no teto de passos e fica a melhor encontrada até ali.
 */
export function applyPromotions(
  lines: readonly PromoLine[],
  promotions: readonly Promotion[],
  options: { maxSearchSteps?: number } = {},
): PromotionResult {
  const lineDiscounts = lines.map(() => 0);
  const empty: PromotionResult = {
    applications: [],
    discountCents: 0,
    lineDiscounts,
    truncated: false,
  };
  const pool = buildPool(lines);
  if (pool.units.size === 0) return empty;

  // Padrões que cabem no carrinho, em ordem de cadastro.
  const patterns: Pattern[] = [];
  for (const promotion of [...promotions].sort((a, b) => a.id - b.id)) {
    if (!promotion.active) continue;
    const base = PROMOTION_RULES[promotion.type].pattern(promotion);
    if (base === null) continue;
    const groups = promotion.groups.map((group) => ({
      units: Math.floor(group.qtyMilli / MILLI_PER_UNIT),
      productIds: [...new Set(group.productIds)].filter((id) => pool.units.has(id)),
    }));
    if (groups.some((group) => group.units <= 0 || group.productIds.length === 0)) continue;
    patterns.push({ ...base, groups });
  }
  if (patterns.length === 0) return empty;

  const times = new Map<Pattern, number>();
  const usedBy = new Map<Pattern, Map<number, number>>();
  let truncated = false;
  for (const component of splitComponents(patterns)) {
    const maxSteps = options.maxSearchSteps ?? maxSearchSteps(component.length);
    const solved = solveComponent(component, pool, maxSteps);
    truncated ||= solved.truncated;
    component.forEach((pattern, i) => {
      times.set(pattern, solved.counts[i] ?? 0);
      usedBy.set(pattern, solved.used[i] ?? new Map<number, number>());
    });
  }

  // Unidades de cada produto saem das linhas na ordem do carrinho; o desconto de cada combo é
  // rateado entre essas unidades pelo preço cheio.
  const remaining = lines.map((line) =>
    line.eligible ? Math.floor(line.qtyMilli / MILLI_PER_UNIT) : 0,
  );
  const applications: AppliedPromotion[] = [];
  for (const pattern of patterns) {
    const count = times.get(pattern) ?? 0;
    if (count === 0) continue;
    const pieces: { lineIndex: number; units: number; value: number }[] = [];
    for (const [productId, units] of [...(usedBy.get(pattern)?.entries() ?? [])].sort(
      (a, b) => a[0] - b[0],
    )) {
      let missing = units;
      lines.forEach((line, lineIndex) => {
        if (missing === 0 || line.productId !== productId || !line.eligible) return;
        const take = Math.min(missing, remaining[lineIndex] ?? 0);
        if (take <= 0) return;
        remaining[lineIndex] = (remaining[lineIndex] ?? 0) - take;
        missing -= take;
        pieces.push({ lineIndex, units: take, value: take * line.unitPriceCents });
      });
    }
    pieces.sort((a, b) => a.lineIndex - b.lineIndex);
    const value = sumCents(pieces.map((piece) => piece.value));
    const discount = value - count * pattern.priceCents;
    const shares = apportion(
      discount,
      pieces.map((piece) => piece.value),
    );
    const slices = pieces.map((piece, k) => ({
      lineIndex: piece.lineIndex,
      qtyMilli: piece.units * MILLI_PER_UNIT,
      discountCents: shares[k] ?? 0,
    }));
    for (const slice of slices) {
      lineDiscounts[slice.lineIndex] = (lineDiscounts[slice.lineIndex] ?? 0) + slice.discountCents;
    }
    applications.push({
      promotionId: pattern.promotion.id,
      name: pattern.promotion.name,
      times: count,
      discountCents: discount,
      slices,
    });
  }
  return {
    applications,
    discountCents: sumCents(applications.map((item) => item.discountCents)),
    lineDiscounts,
    truncated,
  };
}
