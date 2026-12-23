// Combos: cadastro e aplicação na venda, com rateio, lucro, item sem estoque, total mudado
// e devolução pelo valor rateado.
import { describe, expect, it } from 'vitest';
import { listAudit, type Actor } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import type { Database } from '../src/db/connection.ts';
import { createProduct } from '../src/products/products.ts';
import {
  activePromotions,
  createCombo,
  getPromotion,
  listPromotions,
  updateCombo,
  type ComboSaveInput,
} from '../src/promotions/promotions.ts';
import { cancelSale, returnItems } from '../src/sales/returns.ts';
import { checkSale, finalizeSale, type SaleInput } from '../src/sales/sales.ts';
import { updateSettings } from '../src/settings/settings.ts';
import { createEntry } from '../src/stock/entries.ts';
import { productLedger } from '../src/stock/ledger.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const ANA: Actor = { userId: null, name: 'Ana' };
const THU = new Date('2026-12-17T15:00:00.000Z');
const FRI_18H = new Date('2026-12-18T21:00:00.000Z');
const FRI_20H = new Date('2026-12-18T23:00:00.000Z');

interface Catalog {
  coca: number;
  salg: number;
  batata: number;
}

function product(
  db: Database,
  name: string,
  priceCents: number,
  codes: { code: string; factorMilli: number; ownPriceCents?: number }[],
): number {
  return createProduct(
    db,
    {
      name,
      categoryId: null,
      priceCents,
      refCost: 20_000,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes,
    },
    ANA,
    THU,
  ).id;
}

function stockIn(
  db: Database,
  productId: number,
  code: string,
  units: number,
  costCents: number,
): void {
  createEntry(
    db,
    {
      note: null,
      lines: [
        { productId, packCode: code, packs: units, totalCostCents: costCents, expiryDate: null },
      ],
    },
    ANA,
    THU,
  );
}

function setup(db: Database): Catalog {
  const coca = product(db, 'Coca-Cola Lata 350ml', 600, [
    { code: 'COCA', factorMilli: 1000 },
    { code: 'COCA12', factorMilli: 12_000, ownPriceCents: 6500 },
  ]);
  const salg = product(db, 'Salgadinho de Milho', 900, [{ code: 'SALG', factorMilli: 1000 }]);
  const batata = product(db, 'Batata Ondulada', 950, [{ code: 'BATATA', factorMilli: 1000 }]);
  stockIn(db, coca, 'COCA', 24, 7200); // R$ 3,00 a unidade
  stockIn(db, salg, 'SALG', 10, 4000); // R$ 4,00
  stockIn(db, batata, 'BATATA', 10, 4500); // R$ 4,50
  openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
  return { coca, salg, batata };
}

function combo(catalog: Catalog, overrides: Partial<ComboSaveInput> = {}): ComboSaveInput {
  return {
    name: 'Coca + Salgadinho',
    priceCents: 1800,
    groups: [
      { qtyMilli: 2000, productIds: [catalog.coca] },
      { qtyMilli: 1000, productIds: [catalog.salg, catalog.batata] },
    ],
    ...overrides,
  };
}

let counter = 0;
function sale(catalog: Catalog, overrides: Partial<SaleInput> = {}): SaleInput {
  counter += 1;
  return {
    clientId: `venda-combo-${String(counter).padStart(4, '0')}`,
    lines: [
      { productId: catalog.coca, code: 'COCA', packs: 2, unitPriceCents: 600 },
      { productId: catalog.salg, code: 'SALG', packs: 1, unitPriceCents: 900 },
    ],
    payments: [{ method: 'cash', amountCents: 2000 }],
    ...overrides,
  };
}

function expectError(work: () => unknown, code: string): void {
  expect(work).toThrow(expect.objectContaining({ code }) as Error);
}

describe('cadastro de combos', () => {
  it('cria, lista, muda e desativa, com a faixa de preço normal e a auditoria', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    const created = createCombo(db, combo(catalog), ANA, THU);
    expect(created).toMatchObject({
      type: 'combo',
      name: 'Coca + Salgadinho',
      active: true,
      priceCents: 1800,
      normalRange: { minCents: 2100, maxCents: 2150 },
      groups: [
        { qtyMilli: 2000, products: [{ id: catalog.coca, name: 'Coca-Cola Lata 350ml' }] },
        {
          qtyMilli: 1000,
          products: [
            { id: catalog.batata, name: 'Batata Ondulada' },
            { id: catalog.salg, name: 'Salgadinho de Milho' },
          ],
        },
      ],
    });
    expectError(
      () => createCombo(db, combo(catalog, { name: 'coca + SALGADINHO' }), ANA, THU),
      'PROMOTION_NAME_TAKEN',
    );
    expectError(
      () => createCombo(db, combo(catalog, { name: 'Outro', priceCents: 0 }), ANA, THU),
      'PROMOTION_INVALID',
    );
    expectError(
      () =>
        createCombo(
          db,
          combo(catalog, { name: 'Outro', groups: [{ qtyMilli: 2000, productIds: [999] }] }),
          ANA,
          THU,
        ),
      'PROMOTION_PRODUCT_NOT_FOUND',
    );
    const updated = updateCombo(
      db,
      created.id,
      combo(catalog, {
        priceCents: 1700,
        active: false,
        groups: [{ qtyMilli: 3000, productIds: [catalog.coca] }],
      }),
      ANA,
      FRI_18H,
    );
    expect(updated).toMatchObject({
      active: false,
      priceCents: 1700,
      groups: [{ qtyMilli: 3000 }],
    });
    expect(activePromotions(db)).toEqual([]);
    expect(listPromotions(db, 'active')).toEqual([]);
    expect(listPromotions(db).map((item) => item.id)).toEqual([created.id]);
    expect(getPromotion(db, 999)).toBeNull();
    expect(
      listAudit(db)
        .filter((entry) => entry.action.startsWith('promotion_'))
        .map((entry) => entry.action)
        .reverse(),
    ).toEqual(['promotion_created', 'promotion_updated']);
  });

  it('a tela aberta antes não desfaz o que mudou depois', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    const opened = createCombo(db, combo(catalog), ANA, THU);
    const cheaper = combo(catalog, { priceCents: 1600, openedAt: opened.updatedAt });
    const changed = updateCombo(db, opened.id, cheaper, ANA, FRI_18H);
    const stale = combo(catalog, { name: 'Coca e salgado', openedAt: opened.updatedAt });
    expect(() => updateCombo(db, opened.id, stale, ANA, FRI_20H)).toThrow(
      expect.objectContaining({
        code: 'PROMOTION_CHANGED',
        status: 409,
        details: { promotion: changed },
      }),
    );
    expect(getPromotion(db, opened.id)).toEqual(changed);
  });

  it('combo com a resposta perdida: salvar de novo é o mesmo combo', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    const request = combo(catalog, { clientId: 'combo-novo-0001' });
    const first = createCombo(db, request, ANA, THU);
    expect(createCombo(db, { ...request, priceCents: 1750 }, ANA, FRI_18H)).toMatchObject({
      id: first.id,
      priceCents: 1750,
    });
    expect(listPromotions(db)).toHaveLength(1);
    // Atrasada, depois de outra mudança: não desfaz.
    expect(createCombo(db, request, ANA, FRI_20H)).toMatchObject({ priceCents: 1750 });
  });
});

describe('combo na venda', () => {
  it('desconto rateado nos itens; cada item baixa o próprio lote; lucro por produto e do combo', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    const created = createCombo(db, combo(catalog), ANA, THU);
    const check = checkSale(db, sale(catalog).lines, FRI_20H);
    expect(check).toMatchObject({
      grossCents: 2100,
      discountCents: 300,
      totalCents: 1800,
      promotions: [
        { promotionId: created.id, name: 'Coca + Salgadinho', times: 1, discountCents: 300 },
      ],
      lines: [{ discountCents: 171 }, { discountCents: 129 }],
    });
    const { sale: done } = finalizeSale(
      db,
      { ...sale(catalog), expectedTotalCents: 1800 },
      ANA,
      FRI_20H,
    );
    expect(done).toMatchObject({
      grossCents: 2100,
      discountCents: 300,
      totalCents: 1800,
      changeCents: 200,
      costCents: 1000,
      promotions: [{ promotionId: created.id, times: 1, discountCents: 300 }],
      items: [
        { grossCents: 1200, discountCents: 171, netCents: 1029, costCents: 600 },
        { grossCents: 900, discountCents: 129, netCents: 771, costCents: 400 },
      ],
    });
    // Lucro por produto (líquido − custo) e do combo (a venda): 429 + 371 = 800.
    expect(done.items.map((item) => item.netCents - item.costCents)).toEqual([429, 371]);
    expect(done.totalCents - done.costCents).toBe(800);
    const applied = db
      .prepare('SELECT qty_milli, discount_cents FROM sale_promotion_items ORDER BY id')
      .all();
    expect(applied).toEqual([
      { qty_milli: 2000, discount_cents: 171 },
      { qty_milli: 1000, discount_cents: 129 },
    ]);
    expect(productLedger(db, catalog.coca).totalQtyMilli).toBe(22_000);
  });

  it('"qualquer um destes": usa o item que dá mais desconto; o nome fica como estava', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    const created = createCombo(db, combo(catalog), ANA, THU);
    const { sale: done } = finalizeSale(
      db,
      sale(catalog, {
        lines: [
          { productId: catalog.coca, code: 'COCA', packs: 2, unitPriceCents: 600 },
          { productId: catalog.salg, code: 'SALG', packs: 1, unitPriceCents: 900 },
          { productId: catalog.batata, code: 'BATATA', packs: 1, unitPriceCents: 950 },
        ],
        payments: [{ method: 'cash', amountCents: 5000 }],
      }),
      ANA,
      FRI_20H,
    );
    // A batata (R$ 9,50) entra no combo no lugar do salgadinho: desconto de R$ 3,50.
    expect(done.discountCents).toBe(350);
    expect(done.items.map((item) => item.discountCents)).toEqual([195, 0, 155]);
    updateCombo(db, created.id, combo(catalog, { name: 'Combo novo' }), ANA, FRI_20H);
    expect(done.promotions[0]?.name).toBe('Coca + Salgadinho');
  });

  it('total mudado durante a venda: recusa com o total novo; sem o total esperado, aceita', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    createCombo(db, combo(catalog), ANA, THU);
    let caught: unknown;
    try {
      finalizeSale(db, { ...sale(catalog), expectedTotalCents: 2100 }, ANA, FRI_20H);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: 'SALE_TOTAL_CHANGED',
      details: { totalCents: 1800, discountCents: 300 },
    });
    expect(finalizeSale(db, sale(catalog), ANA, FRI_20H).sale.totalCents).toBe(1800);
  });

  it('fardo com preço próprio não entra; combo inativo não se aplica', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    const created = createCombo(db, combo(catalog), ANA, THU);
    const pack = checkSale(
      db,
      [
        { productId: catalog.coca, code: 'COCA12', packs: 1, unitPriceCents: 6500 },
        { productId: catalog.salg, code: 'SALG', packs: 1, unitPriceCents: 900 },
      ],
      FRI_20H,
    );
    expect(pack.discountCents).toBe(0);
    updateCombo(db, created.id, combo(catalog, { active: false }), ANA, FRI_18H);
    expect(checkSale(db, sale(catalog).lines, FRI_20H).discountCents).toBe(0);
  });

  it('combo com item sem estoque segue a política do item', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    createCombo(db, combo(catalog), ANA, THU);
    const noStock = product(db, 'Amendoim', 950, [{ code: 'AMEND', factorMilli: 1000 }]);
    const withPeanut = createCombo(
      db,
      {
        name: 'Coca + Amendoim',
        priceCents: 1900,
        groups: [
          { qtyMilli: 2000, productIds: [catalog.coca] },
          { qtyMilli: 1000, productIds: [noStock] },
        ],
      },
      ANA,
      THU,
    );
    const lines = [
      { productId: catalog.coca, code: 'COCA', packs: 2, unitPriceCents: 600 },
      { productId: noStock, code: 'AMEND', packs: 1, unitPriceCents: 950 },
    ];
    const allowed = finalizeSale(
      db,
      sale(catalog, { lines, payments: [{ method: 'cash', amountCents: 1900 }] }),
      ANA,
      FRI_20H,
    );
    expect(allowed.sale.promotions[0]?.promotionId).toBe(withPeanut.id);
    expect(allowed.warnings).toEqual([expect.objectContaining({ warning: 'no_stock' })]);
    updateSettings(db, { stockPolicy: 'block' }, { ...ANA, role: 'owner' }, FRI_20H);
    expectError(
      () =>
        finalizeSale(
          db,
          sale(catalog, { lines, payments: [{ method: 'cash', amountCents: 1900 }] }),
          ANA,
          FRI_20H,
        ),
      'SALE_STOCK_INSUFFICIENT',
    );
  });

  it('devolução de item de combo volta pelo valor rateado; o cancelamento fecha o total', () => {
    const { db } = freshAppDatabase();
    const catalog = setup(db);
    createCombo(db, combo(catalog), ANA, THU);
    const { sale: done } = finalizeSale(db, sale(catalog), ANA, FRI_20H);
    const partial = returnItems(
      db,
      done.id,
      {
        reason: 'customer_gave_up',
        note: null,
        restock: true,
        refunds: [{ method: 'cash', amountCents: 515 }],
        lines: [{ lineNo: 1, qtyMilli: 1000 }],
      },
      ANA,
      FRI_20H,
    );
    // Linha das 2 Cocas: R$ 12,00 − R$ 1,71 de desconto = R$ 10,29; uma volta por R$ 5,15.
    expect(partial.items[0]?.refundedCents).toBe(515);
    const cancelled = cancelSale(
      db,
      done.id,
      {
        reason: 'customer_gave_up',
        note: null,
        restock: true,
        refunds: [{ method: 'cash', amountCents: 1285 }],
      },
      ANA,
      FRI_20H,
    );
    expect(cancelled.refundedCents).toBe(1800);
  });
});
