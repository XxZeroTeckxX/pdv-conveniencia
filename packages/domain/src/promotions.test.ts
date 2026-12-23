import { describe, expect, it } from 'vitest';
import {
  applyPromotions,
  apportion,
  comboNormalPriceRange,
  comboProblem,
  type PromoLine,
  type Promotion,
} from './promotions.ts';
import { UnitAssignment } from './unit-assignment.ts';

const COCA = 1;
const SALG = 2;
const PILSEN = 3;
const PURO = 4;
const LONG = 5;
const PRICES: Record<number, number> = {
  [COCA]: 600,
  [SALG]: 900,
  [PILSEN]: 450,
  [PURO]: 550,
  [LONG]: 800,
};

function line(productId: number, units: number, eligible = true): PromoLine {
  return {
    productId,
    qtyMilli: units * 1000,
    unitPriceCents: PRICES[productId] ?? 100,
    eligible,
  };
}

function combo(
  id: number,
  priceCents: number,
  groups: [number, number[]][],
  active = true,
): Promotion {
  return {
    id,
    type: 'combo',
    name: `Combo ${String(id)}`,
    active,
    params: { priceCents },
    groups: groups.map(([units, productIds]) => ({ qtyMilli: units * 1000, productIds })),
  };
}

const COCA_SALG = combo(1, 1800, [
  [2, [COCA]],
  [1, [SALG]],
]);

describe('distribuição das unidades entre os grupos', () => {
  it('usa a unidade livre mais cara, troca entre grupos quando preciso e desfaz exato', () => {
    // Produtos do mais caro ao mais barato: 0 = Long Neck (800), 1 = Coca (600).
    const assignment = new UnitAssignment(
      [800, 600],
      [1, 1],
      [
        [{ units: 1, products: [0, 1] }], // X: Long Neck ou Coca
        [{ units: 1, products: [0] }], // Y: só Long Neck
      ],
    );
    expect(assignment.add(0)).toBe(true);
    expect(assignment.value).toBe(800);
    const mark = assignment.mark();
    // Y precisa da Long Neck: X cede a dele e pega a Coca.
    expect(assignment.add(1)).toBe(true);
    expect(assignment.value).toBe(1400);
    expect([...assignment.usedBy(0)]).toEqual([[1, 1]]);
    expect([...assignment.usedBy(1)]).toEqual([[0, 1]]);
    expect(assignment.add(1)).toBe(false);
    expect(assignment.value).toBe(1400);
    assignment.undo(mark);
    expect([...assignment.usedBy(0)]).toEqual([[0, 1]]);
    expect(assignment.add(1, 2)).toBe(false);
    assignment.undo(0);
    expect(assignment.value).toBe(0);
    expect(assignment.add(1)).toBe(true);
    expect(assignment.value).toBe(800);
  });
});

describe('combo de produtos específicos', () => {
  it('aplica o combo e rateia o desconto pelo preço cheio, sem centavo perdido', () => {
    const result = applyPromotions([line(COCA, 2), line(SALG, 1)], [COCA_SALG]);
    expect(result.discountCents).toBe(300);
    expect(result.applications).toEqual([
      {
        promotionId: 1,
        name: 'Combo 1',
        times: 1,
        discountCents: 300,
        slices: [
          { lineIndex: 0, qtyMilli: 2000, discountCents: 171 },
          { lineIndex: 1, qtyMilli: 1000, discountCents: 129 },
        ],
      },
    ]);
    expect(result.lineDiscounts).toEqual([171, 129]);
  });

  it('aplica mais de uma vez; sai quando o item é tirado', () => {
    const twice = applyPromotions([line(COCA, 5), line(SALG, 2)], [COCA_SALG]);
    expect(twice.applications[0]?.times).toBe(2);
    expect(twice.discountCents).toBe(600);
    const without = applyPromotions([line(COCA, 5)], [COCA_SALG]);
    expect(without).toMatchObject({ applications: [], discountCents: 0, lineDiscounts: [0] });
  });

  it('fardo com preço próprio não entra; combo inativo ou sem desconto não se aplica', () => {
    expect(applyPromotions([line(COCA, 2, false), line(SALG, 1)], [COCA_SALG]).discountCents).toBe(
      0,
    );
    expect(
      applyPromotions([line(COCA, 2), line(SALG, 1)], [{ ...COCA_SALG, active: false }])
        .discountCents,
    ).toBe(0);
    const expensive = combo(2, 2100, [
      [2, [COCA]],
      [1, [SALG]],
    ]);
    expect(applyPromotions([line(COCA, 2), line(SALG, 1)], [expensive]).discountCents).toBe(0);
  });

  it('unidades do mesmo produto em duas linhas (unidade e fardo sem preço próprio)', () => {
    const result = applyPromotions([line(COCA, 1), line(SALG, 1), line(COCA, 12)], [COCA_SALG]);
    expect(
      result.applications[0]?.slices.map((slice) => [slice.lineIndex, slice.qtyMilli]),
    ).toEqual([
      [0, 1000],
      [1, 1000],
      [2, 1000],
    ]);
    expect(result.lineDiscounts.reduce((sum, value) => sum + value, 0)).toBe(300);
  });
});

describe('melhor combinação para o cliente', () => {
  it('combos concorrentes: escolhe o menor total, sem usar a mesma unidade duas vezes', () => {
    const twoCoca = combo(1, 1000, [[2, [COCA]]]); // desconto 200
    const cocaSalg = combo(2, 1200, [
      [1, [COCA]],
      [1, [SALG]],
    ]); // desconto 300
    const small = applyPromotions([line(COCA, 2), line(SALG, 1)], [twoCoca, cocaSalg]);
    expect(small.applications.map((item) => [item.promotionId, item.times])).toEqual([[2, 1]]);
    expect(small.discountCents).toBe(300);
    const big = applyPromotions([line(COCA, 3), line(SALG, 1)], [twoCoca, cocaSalg]);
    expect(big.applications.map((item) => [item.promotionId, item.times])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    expect(big.discountCents).toBe(500);
  });

  it('empate: fica sempre o combo cadastrado primeiro', () => {
    const first = combo(7, 1000, [[2, [COCA]]]);
    const second = combo(3, 1000, [[2, [COCA]]]);
    const result = applyPromotions([line(COCA, 2)], [first, second]);
    expect(result.applications.map((item) => item.promotionId)).toEqual([3]);
    const again = applyPromotions([line(COCA, 2)], [second, first]);
    expect(again).toEqual(result);
  });

  it('"qualquer um destes": usa as unidades mais caras (maior desconto)', () => {
    const beers = combo(1, 1200, [[3, [PILSEN, PURO, LONG]]]);
    const result = applyPromotions([line(PILSEN, 2), line(LONG, 2), line(PURO, 1)], [beers]);
    // Long, Long e Puro Malte: R$ 21,50 por R$ 12,00.
    expect(result.discountCents).toBe(950);
    expect(
      result.applications[0]?.slices.map((slice) => [slice.lineIndex, slice.qtyMilli]),
    ).toEqual([
      [1, 2000],
      [2, 1000],
    ]);
  });

  it('"qualquer um destes" que disputa com outro combo: distribui para os dois caberem', () => {
    const x = combo(1, 1000, [
      [1, [COCA, LONG]],
      [1, [SALG]],
    ]);
    const y = combo(2, 1000, [
      [1, [COCA]],
      [1, [PURO]],
    ]);
    const result = applyPromotions(
      [line(COCA, 1), line(LONG, 1), line(SALG, 1), line(PURO, 1)],
      [x, y],
    );
    // X fica com a Long Neck (800 + 900 − 1000 = 700); Y com a Coca (600 + 550 − 1000 = 150).
    expect(
      result.applications.map((item) => [item.promotionId, item.times, item.discountCents]),
    ).toEqual([
      [1, 1, 700],
      [2, 1, 150],
    ]);
  });

  it('com teto de passos, para e devolve sempre a mesma resposta', () => {
    const promotions = [
      combo(1, 1000, [[2, [COCA]]]),
      combo(2, 1200, [
        [1, [COCA]],
        [1, [SALG]],
      ]),
      combo(3, 1100, [[2, [PILSEN, PURO, LONG]]]),
      combo(4, 1300, [
        [1, [SALG]],
        [1, [PURO, LONG]],
      ]),
      combo(5, 1200, [[3, [PILSEN]]]),
    ];
    const lines = [line(COCA, 3), line(SALG, 2), line(PILSEN, 3), line(PURO, 2), line(LONG, 2)];
    const exact = applyPromotions(lines, promotions);
    expect(exact.truncated).toBe(false);
    const first = applyPromotions(lines, promotions, { maxSearchSteps: 1 });
    expect(first.truncated).toBe(true);
    expect(first.discountCents).toBeLessThanOrEqual(exact.discountCents);
    expect(applyPromotions(lines, promotions, { maxSearchSteps: 1 })).toEqual(first);
  });
});

describe('rateio e cadastro', () => {
  it('maior resto: a soma fecha exata; empate fica com o primeiro', () => {
    expect(apportion(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(apportion(300, [1200, 900])).toEqual([171, 129]);
    expect(apportion(0, [5, 5])).toEqual([0, 0]);
    expect(apportion(10, [0, 0])).toEqual([0, 0]);
  });

  it('confere o combo do cadastro', () => {
    const ok = { name: 'Coca + Salgadinho', priceCents: 1800, groups: COCA_SALG.groups };
    expect(comboProblem(ok)).toBeNull();
    expect(comboProblem({ ...ok, name: ' ' })).toMatch(/nome/);
    expect(comboProblem({ ...ok, priceCents: 0 })).toMatch(/preço/);
    expect(comboProblem({ ...ok, groups: [] })).toMatch(/pelo menos um item/);
    expect(comboProblem({ ...ok, groups: [{ qtyMilli: 1500, productIds: [COCA] }] })).toMatch(
      /quantidade/,
    );
    expect(comboProblem({ ...ok, groups: [{ qtyMilli: 2000, productIds: [] }] })).toMatch(
      /produto/,
    );
    expect(comboProblem({ ...ok, groups: [{ qtyMilli: 2000, productIds: [COCA, COCA] }] })).toMatch(
      /duas vezes/,
    );
    expect(comboProblem({ ...ok, groups: [{ qtyMilli: 1000, productIds: [COCA] }] })).toMatch(
      /duas unidades/,
    );
    // Dois produtos lidos no mesmo item.
    const together = [{ qtyMilli: 1000, productIds: [COCA, SALG] }];
    expect(comboProblem({ ...ok, groups: together })).toMatch(/um de cada.*"Adicionar item"/);
  });

  it('preço normal do combo pelos preços de hoje: do mais barato ao mais caro', () => {
    const beers = combo(1, 1200, [
      [3, [PILSEN, PURO, LONG]],
      [1, [SALG]],
    ]);
    expect(comboNormalPriceRange(beers.groups, (id) => PRICES[id] ?? null)).toEqual({
      minCents: 3 * 450 + 900,
      maxCents: 3 * 800 + 900,
    });
    expect(comboNormalPriceRange(beers.groups, () => null)).toBeNull();
  });
});

describe('exatidão contra a força bruta', () => {
  /** Gerador fixo (sempre os mesmos carrinhos). */
  function random(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return state / 2_147_483_648;
    };
  }

  /** Maior valor das unidades para as vezes de cada combo, tentando todas as divisões. */
  function bruteValue(
    demands: { units: number; productIds: number[] }[],
    stock: Map<number, number>,
  ): number | null {
    const [first, ...rest] = demands;
    if (first === undefined) return 0;
    let best: number | null = null;
    const pick = (index: number, need: number, taken: number): void => {
      if (need === 0) {
        const value = bruteValue(rest, stock);
        if (value !== null && (best === null || taken + value > best)) best = taken + value;
        return;
      }
      const productId = first.productIds[index];
      if (productId === undefined) return;
      const available = stock.get(productId) ?? 0;
      for (let take = Math.min(need, available); take >= 0; take -= 1) {
        stock.set(productId, available - take);
        pick(index + 1, need - take, taken + take * (PRICES[productId] ?? 100));
        stock.set(productId, available);
      }
    };
    pick(0, first.units, 0);
    return best;
  }

  function bruteDiscount(lines: PromoLine[], promotions: Promotion[]): number {
    const stock = new Map<number, number>();
    for (const item of lines) {
      stock.set(item.productId, (stock.get(item.productId) ?? 0) + item.qtyMilli / 1000);
    }
    let best = 0;
    const counts = promotions.map(() => 0);
    const walk = (index: number): void => {
      if (index === promotions.length) {
        const demands = promotions.flatMap((promotion, i) =>
          promotion.groups.map((group) => ({
            units: (group.qtyMilli / 1000) * (counts[i] ?? 0),
            productIds: group.productIds,
          })),
        );
        const value = bruteValue(
          demands.filter((demand) => demand.units > 0),
          new Map(stock),
        );
        if (value === null) return;
        const paid = promotions.reduce(
          (sum, promotion, i) => sum + promotion.params.priceCents * (counts[i] ?? 0),
          0,
        );
        best = Math.max(best, value - paid);
        return;
      }
      const promotion = promotions[index];
      const size = (promotion?.groups ?? []).reduce((sum, group) => sum + group.qtyMilli / 1000, 0);
      const units = [...stock.values()].reduce((sum, value) => sum + value, 0);
      for (let times = 0; times <= Math.floor(units / size); times += 1) {
        counts[index] = times;
        walk(index + 1);
      }
      counts[index] = 0;
    };
    walk(0);
    return best;
  }

  it('300 carrinhos sorteados: o mesmo desconto que testar todas as combinações', () => {
    const next = random(2026);
    const ids = [COCA, SALG, PILSEN, PURO, LONG];
    const pickIds = (count: number): number[] => [...ids].sort(() => next() - 0.5).slice(0, count);
    let withDiscount = 0;
    let severalCombos = 0;
    for (let run = 0; run < 300; run += 1) {
      const lines = ids
        .filter(() => next() < 0.8)
        .map((id) => line(id, 1 + Math.floor(next() * 3)));
      const promotions = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, i) => {
        const price = 600 + Math.floor(next() * 12) * 100;
        const groupCount = 1 + Math.floor(next() * 2);
        return combo(
          i + 1,
          price,
          Array.from({ length: groupCount }, (): [number, number[]] => [
            // Pelo menos duas unidades no combo, como o cadastro exige.
            groupCount === 1 ? 2 : 1 + Math.floor(next() * 2),
            pickIds(1 + Math.floor(next() * 3)),
          ]),
        );
      });
      const result = applyPromotions(lines, promotions);
      expect(result.truncated).toBe(false);
      if (result.discountCents > 0) withDiscount += 1;
      if (result.applications.length > 1) severalCombos += 1;
      expect(result.discountCents, `carrinho ${String(run)}`).toBe(
        bruteDiscount(lines, promotions),
      );
      expect(result.lineDiscounts.reduce((sum, value) => sum + value, 0)).toBe(
        result.discountCents,
      );
    }
    // O sorteio cobre de fato combos aplicados e disputa entre combos.
    expect(withDiscount).toBeGreaterThan(150);
    expect(severalCombos).toBeGreaterThan(30);
  });

  // Cardápio de uma loja: cervejas (1 a 6), salgadinhos (9 e 10), uísque (11), amendoim (12) e
  // refrigerante (13), com seis combos que disputam as mesmas cervejas.
  const MENU = [0, 450, 500, 550, 650, 900, 500, 750, 850, 900, 800, 2200, 600, 600];
  const BEERS = [1, 2, 3, 4, 5, 6];
  const SNACKS = [9, 10];
  const PARTY = [
    combo(1, 2700, [[6, BEERS]]),
    combo(2, 1800, [[4, BEERS]]),
    combo(3, 4700, [
      [1, [11]],
      [6, BEERS],
    ]),
    combo(4, 1200, [
      [1, BEERS],
      [1, SNACKS],
    ]),
    combo(5, 1400, [
      [2, BEERS],
      [1, [12]],
    ]),
    combo(6, 1300, [
      [1, [13]],
      [1, SNACKS],
    ]),
  ];
  const cart = (units: Record<number, number>): PromoLine[] =>
    Object.entries(units).map(([id, amount]) => ({
      ...line(Number(id), amount),
      unitPriceCents: MENU[Number(id)] ?? 0,
    }));
  const totalOf = (lines: PromoLine[], promotions: Promotion[]): number =>
    lines.reduce((sum, item) => sum + (item.unitPriceCents * item.qtyMilli) / 1000, 0) -
    applyPromotions(lines, promotions).discountCents;

  it('compra de festa também sai pelo menor total', () => {
    // 30 unidades e 5 combos: antes, R$ 168,00.
    expect(totalOf(cart({ 5: 4, 1: 13, 10: 10, 12: 3 }), PARTY.slice(0, 5))).toBe(16_650);
    // Um produto só e dois combos, a partir de 128 unidades: contas inteiras, sem sobra.
    const packs = [combo(1, 2400, [[6, [1]]]), combo(2, 1550, [[4, [1]]])];
    for (let units = 120; units <= 200; units += 1) {
      let best = units * 450;
      for (let six = 0; six * 6 <= units; six += 1) {
        for (let four = 0; six * 6 + four * 4 <= units; four += 1) {
          best = Math.min(best, six * 2400 + four * 1550 + (units - six * 6 - four * 4) * 450);
        }
      }
      expect(totalOf(cart({ 1: units }), packs), `${String(units)} unidades`).toBe(best);
    }
  });

  it('100 festas sorteadas (25 a 96 unidades): igual à busca sem pressa', () => {
    const next = random(121);
    for (let run = 0; run < 100; run += 1) {
      const units: Record<number, number> = {};
      const chosen = Array.from({ length: 2 + Math.floor(next() * 5) }, () => {
        const pick = next();
        if (pick < 0.7) return 1 + Math.floor(next() * 6);
        return pick < 0.9 ? 9 + Math.floor(next() * 2) : 11 + Math.floor(next() * 3);
      });
      const size = 25 + Math.floor(next() * 72);
      for (let unit = 0; unit < size; unit += 1) {
        const id = chosen[Math.floor(next() * chosen.length)] ?? 1;
        units[id] = (units[id] ?? 0) + 1;
      }
      const exact = applyPromotions(cart(units), PARTY, { maxSearchSteps: 300_000 });
      expect(exact.truncated).toBe(false);
      expect(applyPromotions(cart(units), PARTY).discountCents, `festa ${String(run)}`).toBe(
        exact.discountCents,
      );
    }
  });
});
