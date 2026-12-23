// Combos no carrinho da tela de venda: o mesmo motor do servidor, na hora.
import { describe, expect, it } from 'vitest';
import { addToCart, cartTotalCents, type CartLine, type Promotion } from '@pdv/domain';
import { CatalogIndex, type CatalogProduct } from './catalog.ts';
import {
  applyPrices,
  cartPromotions,
  lineFromMatch,
  lineFromProduct,
  priceChangedNotice,
} from './sale-state.ts';

const COCA: CatalogProduct = {
  id: 1,
  name: 'Coca-Cola Lata 350ml',
  active: true,
  priceCents: 600,
  codes: [
    {
      code: 'COCA',
      kind: 'internal',
      factorMilli: 1000,
      label: null,
      priceCents: 600,
      ownPrice: false,
    },
    {
      code: 'COCA6',
      kind: 'internal',
      factorMilli: 6000,
      label: 'Pack 6',
      priceCents: 3600,
      ownPrice: false,
    },
    {
      code: 'COCA12',
      kind: 'internal',
      factorMilli: 12_000,
      label: 'Fardo 12',
      priceCents: 6500,
      ownPrice: true,
    },
  ],
};
const PAO: CatalogProduct = {
  id: 2,
  name: 'Pão Francês',
  active: true,
  priceCents: 75,
  codes: [
    {
      code: 'PAO',
      kind: 'internal',
      factorMilli: 1000,
      label: null,
      priceCents: 75,
      ownPrice: false,
    },
  ],
};

const COMBO: Promotion = {
  id: 1,
  type: 'combo',
  name: '2 Cocas + pão',
  active: true,
  params: { priceCents: 1200 },
  groups: [
    { qtyMilli: 2000, productIds: [COCA.id] },
    { qtyMilli: 1000, productIds: [PAO.id] },
  ],
};

function catalogWith(products: CatalogProduct[], promotions: Promotion[] = [COMBO]): CatalogIndex {
  const catalog = new CatalogIndex();
  catalog.apply({ products, cursor: 'x', full: true, promotions });
  return catalog;
}

function scan(catalog: CatalogIndex, lines: CartLine[], code: string, packs = 1): CartLine[] {
  const match = catalog.findByCode(code);
  if (match === null) throw new Error(`sem o código ${code}`);
  return addToCart(lines, lineFromMatch(match), packs).lines;
}

describe('combos no carrinho', () => {
  it('o catálogo guarda os combos de cada carga', () => {
    const catalog = catalogWith([COCA, PAO]);
    expect(catalog.promotions).toEqual([COMBO]);
    catalog.apply({ products: [], cursor: 'y', full: false, promotions: [] });
    expect(catalog.promotions).toEqual([]);
  });

  it('aplica o combo e reparte o desconto entre as linhas', () => {
    const catalog = catalogWith([COCA, PAO]);
    let lines = scan(catalog, [], 'COCA', 2);
    lines = scan(catalog, lines, 'PAO');
    const result = cartPromotions(lines, catalog, catalog.promotions);
    expect(cartTotalCents(lines) - result.discountCents).toBe(1200);
    expect(result.applications).toEqual([
      expect.objectContaining({
        promotionId: 1,
        name: '2 Cocas + pão',
        times: 1,
        discountCents: 75,
      }),
    ]);
    expect(result.lineDiscounts.reduce((sum, value) => sum + value, 0)).toBe(75);
  });

  it('pack sem preço próprio entra pela unidade; fardo com preço próprio não entra', () => {
    const catalog = catalogWith([COCA, PAO]);
    const pack = scan(catalog, scan(catalog, [], 'COCA6'), 'PAO');
    // 6 Cocas e 1 pão: um combo (2 Cocas + pão), o resto pelo preço normal.
    expect(cartPromotions(pack, catalog, catalog.promotions).discountCents).toBe(75);
    const ownPrice = scan(catalog, scan(catalog, [], 'COCA12'), 'PAO');
    expect(cartPromotions(ownPrice, catalog, catalog.promotions).discountCents).toBe(0);
  });

  it('o preço da unidade sai da linha (já atualizado pela conferência)', () => {
    const catalog = catalogWith([COCA, PAO]);
    let lines = scan(catalog, [], 'COCA', 2);
    lines = addToCart(lines, lineFromProduct(PAO), 1).lines;
    lines = applyPrices(lines, [{ index: 0, unitPriceCents: 650 }]);
    // Normal: 2 × 6,50 + 0,75 = 13,75; o combo sai por 12,00.
    expect(cartPromotions(lines, catalog, catalog.promotions).discountCents).toBe(175);
  });

  it('código que saiu do catálogo ou produto fora dele não entram', () => {
    const catalog = catalogWith([COCA, PAO]);
    let lines = scan(catalog, [], 'COCA', 2);
    lines = scan(catalog, lines, 'PAO');
    const withoutPao = catalogWith([COCA]);
    expect(cartPromotions(lines, withoutPao, withoutPao.promotions).discountCents).toBe(0);
    const otherCode = catalogWith([COCA, { ...PAO, codes: [] }]);
    expect(cartPromotions(lines, otherCode, otherCode.promotions).discountCents).toBe(0);
  });
});

describe('preço velho no carrinho', () => {
  it('fardo com preço que não divide pelas unidades não derruba a tela: usa o preço do produto', () => {
    // O fardo de 12 estava a R$ 40,00 com preço próprio; o administrador tirou o preço
    // próprio, e o catálogo novo chegou antes da conferência atualizar a linha.
    const cincoCocas: Promotion = {
      ...COMBO,
      id: 2,
      name: '5 Cocas por R$\u00a015',
      params: { priceCents: 1500 },
      groups: [{ qtyMilli: 5000, productIds: [COCA.id] }],
    };
    const catalog = catalogWith(
      [{ ...COCA, codes: COCA.codes.map((code) => ({ ...code, ownPrice: false })) }, PAO],
      [cincoCocas],
    );
    const match = catalog.findByCode('COCA12');
    if (match === null) throw new Error('fardo fora do catálogo');
    const fardo = { ...lineFromMatch(match), unitPriceCents: 4000 };
    const pao = lineFromProduct(PAO);
    const lines: CartLine[] = [
      { ...fardo, packs: 1 },
      { ...pao, packs: 1 },
    ];
    const result = cartPromotions(lines, catalog, catalog.promotions);
    expect(Number.isSafeInteger(result.discountCents)).toBe(true);
  });
});

describe('aviso de preço mudado', () => {
  it('o novo total do aviso já desconta os combos, como o Total do painel', () => {
    const catalog = catalogWith([COCA, PAO]);
    let lines = scan(catalog, [], 'COCA', 2);
    lines = scan(catalog, lines, 'PAO');
    // A Coca subiu para R$ 6,50 durante a venda: 2 × 650 + 75 = 1375 sem combo; o combo
    // continua R$ 12,00.
    const next = applyPrices(lines, [{ index: 0, unitPriceCents: 650 }]);
    expect(priceChangedNotice(next, catalog, catalog.promotions)).toBe(
      'O preço mudou. O total agora é R$\u00a012,00.',
    );
  });
});
