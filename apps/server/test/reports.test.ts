// Relatórios de vendas por período, estoque, validade, margem e fechamentos. Os valores esperados saem do cenário de dois dias, calculados à mão.
import { describe, expect, it } from 'vitest';
import { closingsReport } from '../src/reports/cash-report.ts';
import { salesByPeriod } from '../src/reports/sales-report.ts';
import { expiryReport, marginReport, stockValue } from '../src/reports/stock-report.ts';
import { createProduct } from '../src/products/products.ts';
import { removeStock } from '../src/stock/adjustments.ts';
import { createEntry } from '../src/stock/entries.ts';
import { freshAppDatabase } from './helpers/app-db.ts';
import {
  ANA,
  DRINKS,
  FRI,
  product,
  SAT,
  SAT_20H,
  SNACKS,
  THU,
  twoDays,
} from './helpers/two-days.ts';

describe('vendas por período', () => {
  it('por dia: vendas na data do caixa, devoluções na data em que foram feitas', () => {
    const { db } = freshAppDatabase();
    twoDays(db);
    const report = salesByPeriod(db, { from: FRI, to: SAT });
    expect(report.grouping).toBe('day');
    expect(report.rows).toEqual([
      {
        key: FRI,
        salesCount: 4,
        grossCents: 6300,
        discountCents: 300,
        salesCents: 6000,
        refundsCents: 0,
        revenueCents: 6000,
        costCents: 3000,
        profitCents: 3000,
        marginBps: 5000,
        feesCents: 36,
        profitAfterFeesCents: 2964,
        averageTicketCents: 1500,
      },
      {
        key: SAT,
        salesCount: 0,
        grossCents: 0,
        discountCents: 0,
        salesCents: 0,
        refundsCents: 2571,
        revenueCents: -2571,
        costCents: -1300,
        profitCents: -1271,
        marginBps: null,
        feesCents: 0,
        profitAfterFeesCents: -1271,
        averageTicketCents: null,
      },
    ]);
    expect(report.totals).toMatchObject({
      key: 'total',
      revenueCents: 3429,
      costCents: 1700,
      profitCents: 1729,
      profitAfterFeesCents: 1693,
    });
  });

  it('período longo: por mês, com os meses sem movimento em zero', () => {
    const { db } = freshAppDatabase();
    twoDays(db);
    const report = salesByPeriod(db, { from: '2026-10-01', to: '2026-12-31' });
    expect(report.grouping).toBe('month');
    expect(report.rows.map((row) => [row.key, row.salesCount, row.revenueCents])).toEqual([
      ['2026-10', 0, 0],
      ['2026-11', 0, 0],
      ['2026-12', 4, 3429],
    ]);
  });
});

describe('estoque', () => {
  it('valor pelo custo dos lotes e pelo preço de hoje, por categoria', () => {
    const { db } = freshAppDatabase();
    const { coca, salg, gelo } = twoDays(db);
    const report = stockValue(db, SAT_20H);
    expect(report.at).toBe(SAT_20H.toISOString());
    // Lata: 20 (19 no lote original e 1 que sobrou na contagem) a R$ 3,00; salgadinho: 8 a
    // R$ 4,00; gelo: 4 a R$ 6,00 (1 cobriu o vendido sem estoque).
    expect(
      report.products.map((row) => [
        row.productId,
        row.qtyMilli,
        row.costCents,
        row.saleValueCents,
      ]),
    ).toEqual([
      [coca, 20_000, 6000, 12_000],
      [salg, 8000, 3200, 7200],
      [gelo, 4000, 2400, 4800],
    ]);
    expect(report.totals).toEqual({ productsCount: 3, costCents: 11_600, saleValueCents: 24_000 });
    expect(report.byCategory.map((row) => [row.categoryId, row.costCents])).toEqual([
      [DRINKS, 6000],
      [SNACKS, 3200],
      [null, 2400],
    ]);
  });

  it('validade: vencidos e os que vencem no prazo, com o custo em risco; lote vazio fica de fora', () => {
    const { db } = freshAppDatabase();
    const yogurt = createProduct(
      db,
      {
        name: 'Iogurte',
        categoryId: null,
        priceCents: 500,
        refCost: 20_000,
        minStockMilli: 0,
        tracksExpiry: true,
        expiryAlertDays: null,
        codes: [{ code: 'IOG', factorMilli: 1000 }],
      },
      ANA,
      THU,
    ).id;
    const lot = (packs: number, cost: number, expiryDate: string) => ({
      productId: yogurt,
      packCode: 'IOG',
      packs,
      totalCostCents: cost,
      expiryDate,
    });
    createEntry(
      db,
      {
        note: null,
        lines: [
          lot(5, 1000, '2026-12-18'),
          lot(3, 900, '2026-12-22'),
          lot(2, 800, '2027-01-31'),
          lot(1, 200, '2026-12-20'),
        ],
      },
      ANA,
      THU,
    );
    removeStock(
      db,
      { productId: yogurt, reason: 'loss', qtyMilli: 1000, expiryDate: '2026-12-20', note: null },
      ANA,
      THU,
    );
    const report = expiryReport(db, SAT_20H, 7);
    expect(report.today).toBe(SAT);
    expect(
      report.lots.map((row) => [row.expiryDate, row.status, row.qtyMilli, row.costCents]),
    ).toEqual([
      ['2026-12-18', 'expired', 5000, 1000],
      ['2026-12-22', 'expiring', 3000, 900],
    ]);
    expect(report.totals).toEqual({ lots: 2, expiredCostCents: 1000, expiringCostCents: 900 });
  });

  it('margem cadastrada: a menor primeiro; custo zerado no fim, avisado; desativado fica de fora', () => {
    const { db } = freshAppDatabase();
    product(db, 'Coca-Cola Lata 350ml', DRINKS, 600, 30_000, 'COCA');
    product(db, 'Bala no prejuízo', null, 300, 40_000, 'BALA');
    product(db, 'Sem custo', null, 500, 0, 'SEMCUSTO');
    const old = product(db, 'Fora de linha', null, 100, 90_000, 'VELHO');
    db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(old);
    expect(marginReport(db).map((row) => [row.name, row.marginBps, row.costMissing])).toEqual([
      ['Bala no prejuízo', -3333, false],
      ['Coca-Cola Lata 350ml', 5000, false],
      ['Sem custo', 10_000, true],
    ]);
  });
});

describe('fechamentos de caixa', () => {
  it('cada caixa com vendas, reembolsos, esperado, contado e Pix e cartão; totais do período', () => {
    const { db } = freshAppDatabase();
    twoDays(db);
    const report = closingsReport(db, { from: FRI, to: SAT }, SAT_20H);
    expect(report.rows).toEqual([
      {
        sessionId: 1,
        businessDate: FRI,
        status: 'closed',
        openedBy: 'Ana',
        closedBy: 'Ana',
        salesCount: 4,
        salesTotalCents: 6000,
        refundsTotalCents: 0,
        withdrawalsCents: 0,
        suppliesCents: 0,
        // Fundo R$ 100,00 + R$ 25,00 em dinheiro; contados R$ 100,00.
        expectedCashCents: 12_500,
        countedCashCents: 10_000,
        differenceCents: -2500,
        methods: {
          pix: { systemCents: 1700, checkedCents: null },
          debit: { systemCents: 1800, checkedCents: null },
          credit: { systemCents: 0, checkedCents: null },
        },
      },
      {
        sessionId: 2,
        businessDate: SAT,
        status: 'open',
        openedBy: 'Ana',
        closedBy: null,
        salesCount: 0,
        salesTotalCents: 0,
        refundsTotalCents: 2571,
        withdrawalsCents: 0,
        suppliesCents: 0,
        // Aberto: o esperado de agora (fundo − R$ 13,00 devolvidos em dinheiro).
        expectedCashCents: 8700,
        countedCashCents: null,
        differenceCents: null,
        methods: {
          pix: { systemCents: -500, checkedCents: null },
          debit: { systemCents: -771, checkedCents: null },
          credit: { systemCents: 0, checkedCents: null },
        },
      },
    ]);
    expect(report.totals).toEqual({
      sessions: 2,
      salesTotalCents: 6000,
      refundsTotalCents: 2571,
      withdrawalsCents: 0,
      suppliesCents: 0,
      overCents: 0,
      shortCents: -2500,
      differenceCents: -2500,
    });
  });
});
