// Relatório de lucro: combos, taxas congeladas, pagamento misto,
// devolução e cancelamento no dia em que foram feitos, perda e sobra de estoque e a
// diferença de custo da venda sem estoque. Os valores esperados foram calculados à mão.
import { DEFAULT_SETTINGS } from '@pdv/domain';
import { describe, expect, it } from 'vitest';
import { cashCurrent, openCash } from '../src/cash/sessions.ts';
import type { Database } from '../src/db/connection.ts';
import { periodInstants } from '../src/reports/period.ts';
import { ADJUSTED_SQL, productProfits, profitReport, SETTLED_SQL } from '../src/reports/profit.ts';
import { salesByPeriod } from '../src/reports/sales-report.ts';
import { cancelSale, returnItems } from '../src/sales/returns.ts';
import { updateSettings } from '../src/settings/settings.ts';
import { removeStock } from '../src/stock/adjustments.ts';
import { productLedger } from '../src/stock/ledger.ts';
import { freshAppDatabase } from './helpers/app-db.ts';
import {
  ADMIN,
  ANA,
  DRINKS,
  FRI,
  FRI_18H,
  FRI_20H,
  FRI_23H,
  product,
  SAT,
  SAT_20H,
  sell,
  SNACKS,
  stockIn,
  THU,
  twoDays,
} from './helpers/two-days.ts';

describe('relatório de lucro', () => {
  it('sexta: vendas, combo, taxa, custo e a lata quebrada', () => {
    const { db } = freshAppDatabase();
    twoDays(db);
    const report = profitReport(db, { from: FRI, to: FRI });
    expect(report.totals).toMatchObject({
      salesCount: 4,
      grossCents: 6300,
      discountCents: 300,
      salesCents: 6000,
      refundsCents: 0,
      revenueCents: 6000,
      costCents: 3000,
      grossProfitCents: 3000,
      grossMarginBps: 5000,
      feesCents: 36,
      profitAfterFeesCents: 2964,
      lossesCents: 300,
      gainsCents: 0,
      settlementCents: 0,
      resultCents: 2664,
      averageTicketCents: 1500,
    });
    expect(report.byPromotion).toEqual([
      { promotionId: 1, name: 'Coca + salgadinho', times: 1, discountCents: 300 },
    ]);
  });

  it('sábado: devoluções e cancelamento no dia em que foram feitos, perdas, sobra e acerto do gelo', () => {
    const { db } = freshAppDatabase();
    twoDays(db);
    const report = profitReport(db, { from: SAT, to: SAT });
    expect(report.totals).toMatchObject({
      salesCount: 0,
      salesCents: 0,
      refundsCents: 2571,
      revenueCents: -2571,
      returnedCostCents: 1300,
      costCents: -1300,
      grossProfitCents: -1271,
      grossMarginBps: null,
      feesCents: 0,
      returnLossCents: 400,
      adjustmentLossCents: 400,
      lossesCents: 800,
      gainsCents: 300,
      settlementCents: -100,
      resultCents: -1871,
      averageTicketCents: null,
    });
    expect([report.returnsCount, report.cancellationsCount]).toEqual([2, 1]);
  });

  it('os dois dias: o resultado fecha com o dinheiro e as mercadorias de verdade', () => {
    const { db } = freshAppDatabase();
    const { coca, salg, gelo } = twoDays(db);
    // Taxa mudada depois: o relatório continua com a taxa congelada na venda.
    updateSettings(
      db,
      { paymentFeesBps: { cash: 0, pix: 0, debit: 500, credit: 500 } },
      ADMIN,
      SAT_20H,
    );
    const report = profitReport(db, { from: FRI, to: SAT });
    // Entrou R$ 34,29 líquido; as mercadorias que se foram custaram R$ 26,00 (6 latas
    // vendidas e 1 quebrada, o salgadinho devolvido estragado e o da falta, o gelo pelo custo
    // real, menos a lata que sobrou); R$ 0,36 de taxa: R$ 7,93.
    expect(report.totals).toMatchObject({
      revenueCents: 3429,
      costCents: 1700,
      grossProfitCents: 1729,
      grossMarginBps: 5042,
      feesCents: 36,
      profitAfterFeesCents: 1693,
      lossesCents: 1100,
      resultCents: 793,
    });
    expect(report.byProduct).toEqual([
      {
        productId: coca,
        name: 'Coca-Cola Lata 350ml',
        categoryId: DRINKS,
        categoryName: 'Refrigerantes e sucos',
        soldQtyMilli: 7000,
        returnedQtyMilli: 3000,
        salesCents: 4029,
        refundsCents: 1800,
        revenueCents: 2229,
        costCents: 1200,
        profitCents: 1029,
        marginBps: 4616,
        lossCents: 300,
      },
      {
        productId: gelo,
        name: 'Gelo 5kg',
        categoryId: null,
        categoryName: null,
        soldQtyMilli: 1000,
        returnedQtyMilli: 0,
        salesCents: 1200,
        refundsCents: 0,
        revenueCents: 1200,
        costCents: 500,
        profitCents: 700,
        marginBps: 5833,
        lossCents: 0,
      },
      {
        productId: salg,
        name: 'Salgadinho de Milho',
        categoryId: SNACKS,
        categoryName: 'Salgadinhos',
        soldQtyMilli: 1000,
        returnedQtyMilli: 1000,
        salesCents: 771,
        refundsCents: 771,
        revenueCents: 0,
        costCents: 0,
        profitCents: 0,
        marginBps: null,
        lossCents: 800,
      },
    ]);
    expect(
      report.byCategory.map((row) => [row.name, row.revenueCents, row.profitCents, row.lossCents]),
    ).toEqual([
      ['Refrigerantes e sucos', 2229, 1029, 300],
      [null, 1200, 700, 0],
      ['Salgadinhos', 0, 0, 800],
    ]);
    // Pagamento misto: o custo da venda D vai 5/12 para o Pix e 7/12 para o dinheiro.
    expect(report.byMethod).toEqual([
      {
        method: 'cash',
        salesCents: 2500,
        refundsCents: 1300,
        revenueCents: 1200,
        costCents: 600,
        feesCents: 0,
        profitCents: 600,
      },
      {
        method: 'pix',
        salesCents: 1700,
        refundsCents: 500,
        revenueCents: 1200,
        costCents: 500,
        feesCents: 0,
        profitCents: 700,
      },
      {
        method: 'debit',
        salesCents: 1800,
        refundsCents: 771,
        revenueCents: 1029,
        costCents: 600,
        feesCents: 36,
        profitCents: 393,
      },
    ]);
    const sum = (pick: (row: { revenueCents: number; costCents: number }) => number) =>
      report.byMethod.reduce((acc, row) => acc + pick(row), 0);
    expect([sum((row) => row.revenueCents), sum((row) => row.costCents)]).toEqual([3429, 1700]);
  });

  it('período sem nada: tudo zero', () => {
    const { db } = freshAppDatabase();
    const report = profitReport(db, { from: '2026-01-01', to: '2026-01-31' });
    expect(report.totals).toMatchObject({ salesCount: 0, revenueCents: 0, resultCents: 0 });
    expect([report.byProduct, report.byMethod, report.byPromotion]).toEqual([[], [], []]);
  });
});

describe('vendido sem custo', () => {
  it('diz quanto foi, já sem o devolvido; o custo entra no dia da entrada', () => {
    const { db } = freshAppDatabase();
    const gelo = product(db, 'Gelo 5kg', null, 800, 0, 'GELO');
    const agua = product(db, 'Água', null, 500, 20_000, 'AGUA');
    stockIn(db, agua, 'AGUA', 10, 2000);
    openCash(db, { openingFloatCents: 50_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [
        { productId: gelo, code: 'GELO', packs: 7, unitPriceCents: 800 },
        { productId: agua, code: 'AGUA', packs: 1, unitPriceCents: 500 },
      ],
      payments: [{ method: 'cash', amountCents: 6100 }],
    });
    const without = (from: string, to: string) => profitReport(db, { from, to }).withoutCost;
    expect(without(FRI, FRI)).toEqual({ revenueCents: 5600, stillMissing: true });
    returnItems(
      db,
      saleId,
      {
        reason: 'customer_gave_up',
        note: null,
        restock: true,
        refunds: [{ method: 'cash', amountCents: 800 }],
        lines: [{ lineNo: 1, qtyMilli: 1000 }],
      },
      ANA,
      FRI_23H,
    );
    stockIn(db, gelo, 'GELO', 20, 14_400, SAT_20H);
    const friday = profitReport(db, { from: FRI, to: FRI });
    expect(friday.withoutCost).toEqual({ revenueCents: 4800, stillMissing: false });
    expect(friday.totals).toMatchObject({ revenueCents: 5300, costCents: 200 });
    const saturday = profitReport(db, { from: SAT, to: SAT });
    expect(saturday.withoutCost.revenueCents).toBe(0);
    expect(saturday.totals).toMatchObject({ settlementCents: -4320, resultCents: -4320 });
    // Os dois dias juntos: o custo já está na conta, na linha do acerto.
    expect(without(FRI, SAT)).toEqual({ revenueCents: 0, stillMissing: false });
  });

  it('a entrada que só cobre uma parte: o resto continua sem custo na conta', () => {
    const { db } = freshAppDatabase();
    const gelo = product(db, 'Gelo 5kg', null, 800, 0, 'GELO');
    openCash(db, { openingFloatCents: 50_000 }, ANA, FRI_18H);
    sell(db, {
      lines: [{ productId: gelo, code: 'GELO', packs: 10, unitPriceCents: 800 }],
      payments: [{ method: 'cash', amountCents: 8000 }],
    });
    stockIn(db, gelo, 'GELO', 4, 2880, FRI_23H);
    expect(profitReport(db, { from: FRI, to: FRI }).withoutCost).toEqual({
      revenueCents: 4800,
      stillMissing: false,
    });
  });
});

describe('devolução que voltou ao estoque não é perda', () => {
  const back = (db: Database, saleId: number, units: number, cents: number): void => {
    returnItems(
      db,
      saleId,
      {
        reason: 'customer_gave_up',
        note: null,
        restock: true,
        refunds: [{ method: 'cash', amountCents: cents }],
        lines: [{ lineNo: 1, qtyMilli: units * 1000 }],
      },
      ANA,
      FRI_23H,
    );
  };
  const sellGelo = (db: Database, productId: number, packs: number): number =>
    sell(db, {
      lines: [{ productId, code: 'GELO', packs, unitPriceCents: 1000 }],
      payments: [{ method: 'cash', amountCents: packs * 1000 }],
    });
  const today = (db: Database) => profitReport(db, { from: FRI, to: FRI }).totals;

  it('vender e devolver o que não tem estoque deixa o lucro como estava', () => {
    const { db } = freshAppDatabase();
    const gelo = product(db, 'Gelo 5kg', null, 1000, 0, 'GELO'); // cadastro rápido, sem custo
    openCash(db, { openingFloatCents: 50_000 }, ANA, FRI_18H);
    sellGelo(db, gelo, 10);
    const before = today(db);
    db.prepare('UPDATE products SET ref_cost = 50000 WHERE id = ?').run(gelo);
    back(db, sellGelo(db, gelo, 3), 3, 3000);
    expect(today(db)).toMatchObject({
      revenueCents: before.revenueCents,
      costCents: 0,
      lossesCents: 0,
      settlementCents: 0,
      resultCents: before.resultCents,
    });
    expect(productLedger(db, gelo).lotless).toEqual({ qtyMilli: -10_000, costCents: 0 });
  });

  it('de dois lotes com custos diferentes: o custo é o da que ficou com o cliente', () => {
    const { db } = freshAppDatabase();
    const gelo = product(db, 'Gelo 5kg', null, 1000, 0, 'GELO');
    stockIn(db, gelo, 'GELO', 1, 100);
    stockIn(db, gelo, 'GELO', 1, 900);
    openCash(db, { openingFloatCents: 50_000 }, ANA, FRI_18H);
    back(db, sellGelo(db, gelo, 2), 1, 1000);
    expect(today(db)).toMatchObject({
      revenueCents: 1000,
      costCents: 100,
      lossesCents: 0,
      settlementCents: 0,
      resultCents: 900,
    });
  });

  it('vendida sem estoque, acertada pela entrada e devolvida: volta ao lote dela e desfaz o acerto', () => {
    const { db } = freshAppDatabase();
    const gelo = product(db, 'Gelo 5kg', null, 1000, 50_000, 'GELO');
    openCash(db, { openingFloatCents: 50_000 }, ANA, FRI_18H);
    const saleId = sellGelo(db, gelo, 4);
    stockIn(db, gelo, 'GELO', 60, 24_000, FRI_20H); // R$ 4,00, e a venda usou R$ 5,00
    expect(today(db)).toMatchObject({ costCents: 2000, settlementCents: 400 });
    back(db, saleId, 3, 3000);
    expect(productLedger(db, gelo).totalQtyMilli).toBe(59_000);
    // Ficou 1 com o cliente: vendida a R$ 10,00, custou R$ 4,00.
    expect(today(db)).toMatchObject({
      costCents: 500,
      lossesCents: 0,
      settlementCents: 100,
      resultCents: 600,
    });
  });

  it('venda cancelada no mesmo dia não conta como venda', () => {
    const { db } = freshAppDatabase();
    const gelo = product(db, 'Gelo 5kg', null, 1000, 50_000, 'GELO');
    openCash(db, { openingFloatCents: 50_000 }, ANA, FRI_18H);
    sellGelo(db, gelo, 2);
    const wrong = sellGelo(db, gelo, 9);
    cancelSale(
      db,
      wrong,
      {
        reason: 'wrong_entry',
        note: null,
        restock: true,
        refunds: [{ method: 'cash', amountCents: 9000 }],
      },
      ANA,
      FRI_23H,
    );
    expect(today(db)).toMatchObject({ salesCount: 1, averageTicketCents: 2000 });
    expect(salesByPeriod(db, { from: FRI, to: FRI }).totals).toMatchObject({
      salesCount: 1,
      averageTicketCents: 2000,
      revenueCents: 2000,
    });
    expect(cashCurrent(db, FRI_23H).open?.summary).toMatchObject({
      salesCount: 1,
      salesTotalCents: 11_000,
      refundsTotalCents: 9000,
    });
  });
});

describe('dia do caixa nos ajustes de estoque', () => {
  it('ajuste à 01:00 de sábado conta na sexta (a loja fecha às 02:00); às 03:00, no sábado', () => {
    const { db } = freshAppDatabase();
    const salg = product(db, 'Salgadinho de Milho', null, 900, 40_000, 'SALG');
    stockIn(db, salg, 'SALG', 10, 4000);
    expect(periodInstants(db, { from: FRI, to: FRI })).toEqual({
      start: '2026-12-18T03:00:00.000Z',
      end: '2026-12-19T05:00:00.000Z',
    });
    const loss = (at: string): void => {
      removeStock(
        db,
        { productId: salg, reason: 'loss', qtyMilli: 1000, note: null },
        ANA,
        new Date(at),
      );
    };
    loss('2026-12-19T04:00:00.000Z'); // sábado 01:00
    loss('2026-12-19T06:00:00.000Z'); // sábado 03:00
    loss('2026-12-19T06:00:00.000Z');
    expect(profitReport(db, { from: FRI, to: FRI }).totals.adjustmentLossCents).toBe(400);
    expect(profitReport(db, { from: SAT, to: SAT }).totals.adjustmentLossCents).toBe(800);
  });

  it('loja que fecha às 22:00: a baixa das 22:20 conta no dia, e não no seguinte', () => {
    const { db } = freshAppDatabase();
    const hours = DEFAULT_SETTINGS.storeHours.map((day) => ({ ...day, closesAt: '22:00' }));
    updateSettings(db, { storeHours: hours }, ADMIN, THU);
    const salg = product(db, 'Salgadinho de Milho', null, 900, 40_000, 'SALG');
    stockIn(db, salg, 'SALG', 10, 4000);
    removeStock(
      db,
      { productId: salg, reason: 'breakage', qtyMilli: 1000, note: null },
      ANA,
      new Date('2026-12-19T01:20:00.000Z'), // sexta 22:20
    );
    const loss = (day: string): number =>
      profitReport(db, { from: day, to: day }).totals.lossesCents;
    expect([loss(FRI), loss(SAT)]).toEqual([400, 0]);
  });
});

describe('mais vendidos', () => {
  it('só o que vendeu ou voltou: a baixa sozinha não põe o produto na lista', () => {
    const { db } = freshAppDatabase();
    const { salg, gelo } = twoDays(db);
    // No sábado, o gelo só entrou no estoque e a falta do salgadinho só foi contada.
    const agua = product(db, 'Água 500ml', null, 300, 10_000, 'AGUA');
    stockIn(db, agua, 'AGUA', 5, 500);
    removeStock(db, { productId: agua, reason: 'loss', qtyMilli: 1000, note: null }, ANA, SAT_20H);
    const sold = productProfits(db, { from: SAT, to: SAT });
    expect(sold.map((row) => row.productId)).not.toContain(agua);
    expect(sold.every((row) => row.soldQtyMilli > 0 || row.returnedQtyMilli > 0)).toBe(true);
    // A devolução sozinha continua: ela tira do que foi vendido.
    expect(sold.map((row) => row.productId)).toContain(salg);
    expect(sold.map((row) => row.productId)).not.toContain(gelo);
    // No relatório de lucro, a perda da água aparece.
    expect(
      profitReport(db, { from: SAT, to: SAT }).byProduct.find((row) => row.productId === agua),
    ).toMatchObject({ soldQtyMilli: 0, lossCents: 100 });
  });
});

describe('leitura do lucro', () => {
  it('parte dos ajustes do período, sem ler todos os movimentos', () => {
    const { db } = freshAppDatabase();
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${ADJUSTED_SQL}`)
      .all('2026-12-18T00:00:00.000Z', '2026-12-19T00:00:00.000Z')
      .map((row) => String(row.detail));
    expect(plan.filter((step) => step.startsWith('SCAN m'))).toEqual([]);
    expect(plan.some((step) => step.includes('stock_movements_adjustment'))).toBe(true);
    const settled = db
      .prepare(`EXPLAIN QUERY PLAN ${SETTLED_SQL}`)
      .all('2026-12-18T00:00:00.000Z', '2026-12-19T00:00:00.000Z')
      .map((row) => String(row.detail));
    expect(settled[0]).toMatch(/SEARCH .* INDEX stock_movements_settlement/);
    expect(settled.filter((step) => step.startsWith('SCAN'))).toEqual([]);
  });
});
