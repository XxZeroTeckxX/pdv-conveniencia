// Cancelamento e devolução: estoque e caixa revertidos, duplicado recusado, devolver mais
// que o vendido recusado, venda de outro dia, perda e reembolso em mais de uma forma
//.
import { describe, expect, it } from 'vitest';
import { listAudit, type Actor } from '../src/audit/audit.ts';
import { closeCash, getCashReport, openCash } from '../src/cash/sessions.ts';
import type { Database } from '../src/db/connection.ts';
import { createProduct } from '../src/products/products.ts';
import { profitReport } from '../src/reports/profit.ts';
import { cancelSale, returnItems, type ReturnRequest } from '../src/sales/returns.ts';
import { finalizeSale, getSale, listSales, type SaleInput } from '../src/sales/sales.ts';
import { countStock } from '../src/stock/adjustments.ts';
import { createEntry, undoEntry } from '../src/stock/entries.ts';
import { productLedger } from '../src/stock/ledger.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const ANA: Actor = { userId: null, name: 'Ana' };
const BIA: Actor = { userId: null, name: 'Bia' };
// 18/12/2026 é sexta (loja até 02:00); a loja fica em UTC−3.
const THU = new Date('2026-12-17T15:00:00.000Z');
const FRI_18H = new Date('2026-12-18T21:00:00.000Z');
const FRI_20H = new Date('2026-12-18T23:00:00.000Z');
const FRI_23H = new Date('2026-12-19T02:00:00.000Z');
const SAT_18H = new Date('2026-12-19T21:00:00.000Z');
const SAT_20H = new Date('2026-12-19T23:00:00.000Z');
const UN = '7894900011517';
const FARDO = '17894900011514';

function coca(db: Database): number {
  return createProduct(
    db,
    {
      name: 'Coca-Cola Lata 350ml',
      categoryId: null,
      priceCents: 600,
      refCost: 30_000,
      minStockMilli: 0,
      tracksExpiry: true,
      expiryAlertDays: null,
      codes: [
        { code: UN, factorMilli: 1000 },
        { code: FARDO, factorMilli: 12_000, label: 'Fardo 12', ownPriceCents: 6500 },
      ],
    },
    ANA,
    THU,
  ).id;
}

function stockIn(
  db: Database,
  productId: number,
  units: number,
  cost: number,
  expiry: string,
  at = THU,
): void {
  createEntry(
    db,
    {
      note: null,
      lines: [{ productId, packCode: UN, packs: units, totalCostCents: cost, expiryDate: expiry }],
    },
    ANA,
    at,
  );
}

let clientCounter = 0;
function sell(db: Database, input: Omit<SaleInput, 'clientId'>, at = FRI_20H): number {
  clientCounter += 1;
  return finalizeSale(
    db,
    { clientId: `venda-teste-${String(clientCounter).padStart(4, '0')}`, ...input },
    ANA,
    at,
  ).sale.id;
}

function request(overrides: Partial<ReturnRequest> = {}): ReturnRequest {
  return { reason: 'customer_gave_up', note: null, restock: true, refunds: [], ...overrides };
}

function expectError(work: () => unknown, code: string): void {
  expect(work).toThrow(expect.objectContaining({ code }) as Error);
}

function lots(db: Database, productId: number): [string | null, number, number][] {
  return productLedger(db, productId).lots.map((lot) => [
    lot.expiryDate,
    lot.qtyMilli,
    lot.costCents,
  ]);
}

describe('cancelamento', () => {
  it('devolve aos lotes de origem pelo custo de saída e reembolsa no caixa aberto', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2500, '2027-03-31');
    stockIn(db, productId, 12, 3000, '2027-01-31');
    const before = lots(db, productId);
    const sessionId = openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H).session.id;
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 15, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 10_000 }],
    });

    const cancelled = cancelSale(
      db,
      saleId,
      request({ refunds: [{ method: 'cash', amountCents: 9000 }] }),
      BIA,
      FRI_23H,
    );
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      cancelledAt: FRI_23H.toISOString(),
      cancelledBy: 'Bia',
      refundedCents: 9000,
      items: [{ returnedQtyMilli: 15_000, refundedCents: 9000, returnedCostCents: 3625 }],
      returns: [
        {
          kind: 'cancellation',
          reason: 'customer_gave_up',
          restock: true,
          cashSessionId: sessionId,
          refundCents: 9000,
          actor: 'Bia',
          refunds: [{ method: 'cash', amountCents: 9000 }],
          items: [{ lineNo: 1, qtyMilli: 15_000, restockedQtyMilli: 15_000, refundCents: 9000 }],
        },
      ],
    });
    expect(lots(db, productId)).toEqual(before);
    const reversals = db
      .prepare("SELECT count(*) AS n FROM stock_movements WHERE type = 'sale_reversal'")
      .get() as { n: number };
    expect(reversals.n).toBe(2);
    expect(getCashReport(db, sessionId, FRI_23H)?.summary).toMatchObject({
      cashReceivedCents: 10_000,
      changeCents: 1000,
      cashRefundsCents: 9000,
      expectedCashCents: 10_000,
      refundsTotalCents: 9000,
      netByMethod: { cash: 0, pix: 0, debit: 0, credit: 0 },
    });
    const audit = listAudit(db)[0];
    expect(audit).toMatchObject({
      action: 'sale_cancelled',
      entity: 'sale',
      entityId: String(saleId),
      actor: 'Bia',
    });
  });

  it('cancelar de novo, ou devolver da venda cancelada, é recusado', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 2, unitPriceCents: 600 }],
      payments: [{ method: 'pix', amountCents: 1200 }],
    });
    const refunds = [{ method: 'pix' as const, amountCents: 1200 }];
    cancelSale(db, saleId, request({ refunds }), ANA, FRI_23H);
    expectError(
      () => cancelSale(db, saleId, request({ refunds }), ANA, FRI_23H),
      'SALE_ALREADY_CANCELLED',
    );
    expectError(
      () =>
        returnItems(
          db,
          saleId,
          { ...request({ refunds }), lines: [{ lineNo: 1, qtyMilli: 1000 }] },
          ANA,
          FRI_23H,
        ),
      'SALE_ALREADY_CANCELLED',
    );
    expectError(() => cancelSale(db, 999, request(), ANA, FRI_23H), 'SALE_NOT_FOUND');
  });

  it('reembolso em cada forma: soma conferida; dinheiro não passa da gaveta', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    const sessionId = openCash(db, { openingFloatCents: 0 }, ANA, FRI_18H).session.id;
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 5, unitPriceCents: 600 }],
      payments: [
        { method: 'pix', amountCents: 2000 },
        { method: 'cash', amountCents: 1000 },
      ],
    });
    expectError(
      () =>
        cancelSale(
          db,
          saleId,
          request({ refunds: [{ method: 'pix', amountCents: 2000 }] }),
          ANA,
          FRI_23H,
        ),
      'RETURN_REFUND_INVALID',
    );
    // Na gaveta há R$ 10,00 (fundo zero + R$ 10,00 da venda): R$ 30,00 em dinheiro não dá.
    expectError(
      () =>
        cancelSale(
          db,
          saleId,
          request({ refunds: [{ method: 'cash', amountCents: 3000 }] }),
          ANA,
          FRI_23H,
        ),
      'RETURN_CASH_TOO_BIG',
    );
    cancelSale(
      db,
      saleId,
      request({
        refunds: [
          { method: 'pix', amountCents: 2000 },
          { method: 'cash', amountCents: 1000 },
        ],
      }),
      ANA,
      FRI_23H,
    );
    expect(getCashReport(db, sessionId, FRI_23H)?.summary).toMatchObject({
      expectedCashCents: 0,
      refundsByMethod: { cash: 1000, pix: 2000, debit: 0, credit: 0 },
      netByMethod: { cash: 0, pix: 0, debit: 0, credit: 0 },
    });
  });

  it('venda de outro dia: o reembolso sai no caixa de hoje; o caixa da venda não muda', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    const friday = openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H).session.id;
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 2, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 1200 }],
    });
    closeCash(
      db,
      {
        count: { notes: { '10000': 1, '200': 1 }, coinsCents: 0 },
        leftInDrawerCents: 10_000,
        checked: { pix: null, debit: null, credit: null },
        note: null,
      },
      ANA,
      FRI_23H,
    );
    expectError(
      () =>
        returnItems(
          db,
          saleId,
          { ...request(), lines: [{ lineNo: 1, qtyMilli: 1000 }] },
          ANA,
          SAT_18H,
        ),
      'CASH_NOT_OPEN',
    );
    const saturday = openCash(db, { openingFloatCents: 10_000 }, ANA, SAT_18H).session.id;
    const updated = returnItems(
      db,
      saleId,
      {
        ...request({ reason: 'defective', refunds: [{ method: 'cash', amountCents: 600 }] }),
        lines: [{ lineNo: 1, qtyMilli: 1000 }],
      },
      ANA,
      SAT_20H,
    );
    expect(updated.returns[0]?.cashSessionId).toBe(saturday);
    expect(getCashReport(db, friday, SAT_20H)?.session.closing).toMatchObject({
      expectedCashCents: 11_200,
      countedCashCents: 10_200,
    });
    expect(getCashReport(db, friday, SAT_20H)?.summary.cashRefundsCents).toBe(0);
    expect(getCashReport(db, saturday, SAT_20H)?.summary).toMatchObject({
      cashRefundsCents: 600,
      expectedCashCents: 9400,
    });
  });
});

describe('devolução de parte', () => {
  it('por unidade, de um fardo: valor e custo proporcionais, sem centavo perdido', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2500, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [{ productId, code: FARDO, packs: 1, unitPriceCents: 6500 }],
      payments: [{ method: 'cash', amountCents: 6500 }],
    });
    const first = returnItems(
      db,
      saleId,
      {
        ...request({ refunds: [{ method: 'cash', amountCents: 2708 }] }),
        lines: [{ lineNo: 1, qtyMilli: 5000 }],
      },
      ANA,
      FRI_23H,
    );
    expect(first.status).toBe('completed');
    expect(first.items[0]).toMatchObject({
      returnedQtyMilli: 5000,
      refundedCents: 2708,
      returnedCostCents: 1042,
    });
    expect(productLedger(db, productId).totalQtyMilli).toBe(5000);
    expectError(
      () =>
        returnItems(
          db,
          saleId,
          { ...request(), lines: [{ lineNo: 1, qtyMilli: 8000 }] },
          ANA,
          FRI_23H,
        ),
      'RETURN_QTY_TOO_BIG',
    );
    const second = returnItems(
      db,
      saleId,
      {
        ...request({ refunds: [{ method: 'cash', amountCents: 3792 }] }),
        lines: [{ lineNo: 1, qtyMilli: 7000 }],
      },
      ANA,
      FRI_23H,
    );
    expect(second.items[0]).toMatchObject({
      returnedQtyMilli: 12_000,
      refundedCents: 6500,
      returnedCostCents: 2500,
    });
    expect(lots(db, productId)).toEqual([['2027-01-31', 12_000, 2500]]);
    expectError(() => cancelSale(db, saleId, request(), ANA, FRI_23H), 'SALE_NOTHING_TO_RETURN');
  });

  it('devolução de uma linha e depois o cancelamento do resto', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 24, 4800, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [
        { productId, code: UN, packs: 2, unitPriceCents: 600 },
        { productId, code: FARDO, packs: 1, unitPriceCents: 6500 },
      ],
      payments: [
        { method: 'pix', amountCents: 2000 },
        { method: 'cash', amountCents: 5700 },
      ],
    });
    returnItems(
      db,
      saleId,
      {
        ...request({ refunds: [{ method: 'pix', amountCents: 1200 }] }),
        lines: [{ lineNo: 1, qtyMilli: 2000 }],
      },
      ANA,
      FRI_23H,
    );
    const cancelled = cancelSale(
      db,
      saleId,
      request({
        refunds: [
          { method: 'pix', amountCents: 800 },
          { method: 'cash', amountCents: 5700 },
        ],
      }),
      ANA,
      FRI_23H,
    );
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.refundedCents).toBe(7700);
    expect(cancelled.returns.map((item) => [item.kind, item.refundCents])).toEqual([
      ['return', 1200],
      ['cancellation', 6500],
    ]);
    expect(cancelled.returns[1]?.items).toEqual([
      { lineNo: 2, qtyMilli: 12_000, restockedQtyMilli: 12_000, refundCents: 6500 },
    ]);
    expect(productLedger(db, productId).totalQtyMilli).toBe(24_000);
  });

  it('sem voltar ao estoque: fica como perda, com o custo registrado', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 3, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 1800 }],
    });
    const movementsBefore = (
      db.prepare('SELECT count(*) AS n FROM stock_movements').get() as { n: number }
    ).n;
    const updated = returnItems(
      db,
      saleId,
      {
        ...request({
          reason: 'expired',
          restock: false,
          refunds: [{ method: 'cash', amountCents: 600 }],
        }),
        lines: [{ lineNo: 1, qtyMilli: 1000 }],
      },
      ANA,
      FRI_23H,
    );
    expect(updated.returns[0]).toMatchObject({
      restock: false,
      items: [{ qtyMilli: 1000, restockedQtyMilli: 0 }],
    });
    expect(updated.items[0]?.returnedCostCents).toBe(200);
    expect((db.prepare('SELECT count(*) AS n FROM stock_movements').get() as { n: number }).n).toBe(
      movementsBefore,
    );
    expect(productLedger(db, productId).totalQtyMilli).toBe(9000);
  });

  it('item vendido sem estoque: volta abatendo o negativo; já acertado por uma entrada, volta para o lote dela', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 2, 400, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const first = sell(db, {
      lines: [{ productId, code: UN, packs: 5, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 3000 }],
    });
    expect(productLedger(db, productId).lotless.qtyMilli).toBe(-3000);
    cancelSale(
      db,
      first,
      request({ refunds: [{ method: 'cash', amountCents: 3000 }] }),
      ANA,
      FRI_23H,
    );
    expect(productLedger(db, productId)).toMatchObject({
      totalQtyMilli: 2000,
      lotless: { qtyMilli: 0 },
    });

    // Vende sem estoque de novo, a entrada regulariza o negativo, e então devolve tudo.
    const second = sell(db, {
      lines: [{ productId, code: UN, packs: 5, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 3000 }],
    });
    stockIn(db, productId, 10, 2000, '2027-02-28', FRI_20H);
    expect(productLedger(db, productId).lotless.qtyMilli).toBe(0);
    const total = productLedger(db, productId).totalQtyMilli;
    const updated = cancelSale(
      db,
      second,
      request({ refunds: [{ method: 'cash', amountCents: 3000 }] }),
      ANA,
      FRI_23H,
    );
    // As 5 voltam: 3 para o lote que acertou o negativo e 2 para o de onde saíram.
    expect(updated.returns[0]?.items[0]).toMatchObject({ qtyMilli: 5000, restockedQtyMilli: 5000 });
    expect(productLedger(db, productId)).toMatchObject({
      totalQtyMilli: total + 5000,
      lotless: { qtyMilli: 0, costCents: 0 },
    });
    expect(lots(db, productId)).toEqual([
      ['2027-01-31', 2000, 400],
      ['2027-02-28', 10_000, 2000],
    ]);
  });

  it('linha de dois lotes: cada parte leva o custo do lote de onde saiu, e a soma fecha', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 1, 100, '2027-01-31');
    stockIn(db, productId, 1, 900, '2027-02-28');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 2, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 1200 }],
    });
    const one = (restock: boolean) =>
      returnItems(
        db,
        saleId,
        {
          ...request({ restock, refunds: [{ method: 'cash', amountCents: 600 }] }),
          lines: [{ lineNo: 1, qtyMilli: 1000 }],
        },
        ANA,
        FRI_23H,
      );
    // A que estragou é a do último lote (R$ 9,00); a outra volta para o dela (R$ 1,00).
    expect(one(false).items[0]?.returnedCostCents).toBe(900);
    expect(one(true).items[0]?.returnedCostCents).toBe(1000);
    expect(lots(db, productId)).toEqual([['2027-01-31', 1000, 100]]);
  });

  describe('vendido sem estoque: volta para o que cobriu aquelas unidades', () => {
    const cash = (cents: number) => [{ method: 'cash' as const, amountCents: cents }];
    const store = () => {
      const { db } = freshAppDatabase();
      const productId = coca(db); // R$ 6,00, com custo de referência de R$ 3,00
      openCash(db, { openingFloatCents: 100_000 }, ANA, FRI_18H);
      let at = FRI_20H.getTime();
      const next = () => new Date((at += 60_000));
      return {
        db,
        productId,
        sale: (units: number) =>
          sell(
            db,
            {
              lines: [{ productId, code: UN, packs: units, unitPriceCents: 600 }],
              payments: cash(units * 600),
            },
            next(),
          ),
        /** Devolve unidades da primeira linha; diz quantas voltaram ao estoque e o custo delas. */
        back: (saleId: number, units: number, restock = true) => {
          returnItems(
            db,
            saleId,
            {
              ...request({ restock, refunds: cash(units * 600) }),
              lines: [{ lineNo: 1, qtyMilli: units * 1000 }],
            },
            ANA,
            next(),
          );
          return Object.values(
            db
              .prepare(
                'SELECT restocked_qty_milli, cost_cents FROM return_items ORDER BY id DESC LIMIT 1',
              )
              .get() ?? {},
          );
        },
        enter: (units: number, cost: number, expiry: string) => {
          stockIn(db, productId, units, cost, expiry, next());
        },
        count: (units: number, expiryDate: string | null = null) => {
          countStock(
            db,
            { productId, countedQtyMilli: units * 1000, expiryDate, note: null },
            ANA,
            next(),
          );
        },
        profit: () => {
          const { totals } = profitReport(db, { from: '2026-12-01', to: '2026-12-31' });
          return {
            perdas: totals.lossesCents,
            acerto: totals.settlementCents,
            lucro: totals.resultCents,
          };
        },
      };
    };

    it('zerado por uma contagem que não achou nada: vira um lote, e não uma perda', () => {
      const { db, productId, sale, back, count, profit } = store();
      const saleId = sale(3);
      count(0);
      expect(back(saleId, 2)).toEqual([2000, 600]);
      expect(lots(db, productId)).toEqual([[null, 2000, 600]]);
      expect(profit()).toEqual({ perdas: 0, acerto: 0, lucro: 300 });
      expect(back(saleId, 1, false)).toEqual([0, 300]); // esta estragou
      expect(profit()).toEqual({ perdas: 300, acerto: 0, lucro: -300 });
    });

    it('zerado por uma contagem com sobra: volta para ela, com a validade contada', () => {
      const { db, productId, sale, back, count, profit } = store();
      const saleId = sale(7);
      count(4, '2027-05-31');
      expect(back(saleId, 1)).toEqual([1000, 300]);
      expect(lots(db, productId)).toEqual([['2027-05-31', 5000, 1500]]);
      expect(profit()).toEqual({ perdas: 0, acerto: 0, lucro: 1800 });
    });

    it('não vai para o lote que acertou outra venda, talvez já vencido', () => {
      const { db, productId, sale, back, enter, count, profit } = store();
      const old = sale(2);
      enter(2, 500, '2027-01-31'); // acerta a primeira venda
      const recent = sale(2); // o custo de referência já é o da entrada: R$ 2,50
      count(0);
      expect(back(recent, 2)).toEqual([2000, 500]);
      expect(lots(db, productId)).toEqual([[null, 2000, 500]]);
      expect(back(old, 2)).toEqual([2000, 600]);
      expect(lots(db, productId)).toEqual([
        ['2027-01-31', 2000, 500],
        [null, 2000, 500],
      ]);
      expect(profit()).toEqual({ perdas: 0, acerto: 0, lucro: 0 });
    });

    it('o lote não recebe de volta mais do que saiu dele', () => {
      const { db, productId, sale, back, enter, count } = store();
      sale(1);
      enter(2, 1000, '2027-01-31'); // 1 acerta a venda anterior
      const both = sale(2); // 1 do lote e 1 sem estoque
      const none = sale(1);
      count(0);
      expect(back(both, 2)).toEqual([2000, 1000]);
      expect(back(none, 1)).toEqual([1000, 500]);
      expect(lots(db, productId)).toEqual([
        ['2027-01-31', 1000, 500],
        [null, 1000, 500],
        [null, 1000, 500],
      ]);
    });

    it('a linha que saiu em parte do mesmo lote que a acertou leva o custo certo a cada vez', () => {
      const { db, productId, sale, back, enter, count, profit } = store();
      enter(11, 5500, '2027-01-31'); // R$ 5,00 cada
      const other = sale(5);
      db.prepare('UPDATE products SET ref_cost = 90000').run();
      const saleId = sale(10); // 6 do lote e 4 sem estoque, a R$ 9,00
      back(other, 5);
      count(1); // confere: 4 das que voltaram já tinham saído
      expect(back(saleId, 4)).toEqual([4000, 3600]);
      expect(back(saleId, 4)).toEqual([4000, 2000]);
      expect(back(saleId, 2)).toEqual([2000, 1000]);
      expect(lots(db, productId)).toEqual([['2027-01-31', 11_000, 5500]]);
      expect(profit()).toEqual({ perdas: 0, acerto: 0, lucro: 0 });
    });

    it('a que abateu o que faltava de outra venda deixa com ela o lote que a cobriu', () => {
      const { db, productId, sale, back, enter, profit } = store();
      const first = sale(2);
      enter(2, 500, '2027-01-31');
      const second = sale(1); // ainda por lançar
      expect(back(first, 1)).toEqual([1000, 300]); // supre a segunda venda
      expect(productLedger(db, productId)).toMatchObject({ totalQtyMilli: 0, lots: [] });
      expect(back(second, 1)).toEqual([1000, 250]);
      expect(back(first, 1)).toEqual([1000, 300]);
      expect(lots(db, productId)).toEqual([['2027-01-31', 2000, 500]]);
      expect(profit()).toEqual({ perdas: 0, acerto: 0, lucro: 0 });
    });

    it('com a entrada errada desfeita, volta para a que ficou no lugar dela', () => {
      const { db, productId, sale, back, enter } = store();
      const saleId = sale(2);
      enter(6, 6000, '2027-01-31');
      enter(4, 800, '2027-02-28');
      undoEntry(db, 1, ANA, FRI_23H);
      expect(back(saleId, 2)).toEqual([2000, 600]);
      expect(lots(db, productId)).toEqual([['2027-02-28', 4000, 800]]);
    });

    it('a que se perdeu não segura o lugar das outras', () => {
      const { db, productId, sale, back, enter } = store();
      const saleId = sale(4);
      enter(3, 750, '2027-01-31'); // uma ainda falta
      expect(back(saleId, 1, false)).toEqual([0, 300]);
      expect(back(saleId, 2)).toEqual([2000, 600]); // uma supre a que falta
      expect(back(saleId, 1)).toEqual([1000, 300]);
      expect(lots(db, productId)).toEqual([['2027-01-31', 2000, 500]]);
    });
  });

  it('a venda mudou em outro aparelho: recusa e diz por quê', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 3, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 1800 }],
    });
    const one = (seenReturns: number, qtyMilli = 1000) =>
      returnItems(
        db,
        saleId,
        {
          ...request({ refunds: [{ method: 'cash', amountCents: (qtyMilli / 1000) * 600 }] }),
          seenReturns,
          lines: [{ lineNo: 1, qtyMilli }],
        },
        ANA,
        FRI_23H,
      );
    expect(one(0).returns).toHaveLength(1);
    expect(() => one(0)).toThrow(/teve outra devolução enquanto a janela estava aberta/);
    expect(() => one(1, 3000)).toThrow('De Coca-Cola Lata 350ml, só dá para devolver 2.');
    expect(one(1).returns).toHaveLength(2);
  });

  it('motivo, linhas e quantidades conferidos', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 2, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 1200 }],
    });
    const back =
      (lines: { lineNo: number; qtyMilli: number }[], overrides: Partial<ReturnRequest> = {}) =>
      () =>
        returnItems(
          db,
          saleId,
          { ...request({ refunds: [{ method: 'cash', amountCents: 600 }], ...overrides }), lines },
          ANA,
          FRI_23H,
        );
    expectError(
      back([{ lineNo: 1, qtyMilli: 1000 }], { reason: 'other' }),
      'RETURN_REASON_INVALID',
    );
    expectError(
      back([{ lineNo: 1, qtyMilli: 1000 }], { reason: 'sumiu' }),
      'RETURN_REASON_INVALID',
    );
    expectError(back([]), 'RETURN_EMPTY');
    expectError(back([{ lineNo: 2, qtyMilli: 1000 }]), 'RETURN_LINE_INVALID');
    expectError(
      back([
        { lineNo: 1, qtyMilli: 1000 },
        { lineNo: 1, qtyMilli: 1000 },
      ]),
      'RETURN_LINE_INVALID',
    );
    expectError(back([{ lineNo: 1, qtyMilli: 0 }]), 'RETURN_QTY_INVALID');
    expectError(back([{ lineNo: 1, qtyMilli: 3000 }]), 'RETURN_QTY_TOO_BIG');
    const done = back([{ lineNo: 1, qtyMilli: 1000 }], {
      reason: 'other',
      note: '  cliente trocou de ideia ',
    })();
    expect(done.returns[0]?.note).toBe('cliente trocou de ideia');
  });
});

describe('caixa e lista de vendas', () => {
  it('o caixa mostra as devoluções de vendas de outros dias, e só elas', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 24, 4800, '2027-01-31');
    const friday = openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H).session.id;
    const line = { productId, code: UN, packs: 3, unitPriceCents: 600 };
    const old = sell(db, { lines: [line], payments: [{ method: 'pix', amountCents: 1800 }] });
    closeCash(
      db,
      {
        count: { notes: { '10000': 1 }, coinsCents: 0 },
        leftInDrawerCents: 10_000,
        checked: { pix: null, debit: null, credit: null },
        note: null,
      },
      ANA,
      FRI_23H,
    );
    const saturday = openCash(db, { openingFloatCents: 10_000 }, ANA, SAT_18H).session.id;
    const fresh = sell(
      db,
      { lines: [line], payments: [{ method: 'cash', amountCents: 1800 }] },
      SAT_20H,
    );
    for (const [saleId, method] of [
      [fresh, 'cash'],
      [old, 'pix'],
    ] as const) {
      returnItems(
        db,
        saleId,
        {
          ...request({ refunds: [{ method, amountCents: 600 }] }),
          lines: [{ lineNo: 1, qtyMilli: 1000 }],
        },
        BIA,
        SAT_20H,
      );
    }
    expect(getCashReport(db, saturday, SAT_20H)?.otherDayReturns).toMatchObject([
      {
        saleId: old,
        saleBusinessDate: '2026-12-18',
        kind: 'return',
        actor: 'Bia',
        refundCents: 600,
        refunds: [{ method: 'pix', amountCents: 600 }],
      },
    ]);
    expect(getCashReport(db, friday, SAT_20H)?.otherDayReturns).toEqual([]);
  });

  it('o fechamento confere Pix e cartão já sem os estornos', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 2, unitPriceCents: 600 }],
      payments: [{ method: 'debit', amountCents: 1200 }],
    });
    returnItems(
      db,
      saleId,
      {
        ...request({ refunds: [{ method: 'debit', amountCents: 600 }] }),
        lines: [{ lineNo: 1, qtyMilli: 1000 }],
      },
      ANA,
      FRI_23H,
    );
    const closed = closeCash(
      db,
      {
        count: { notes: { '10000': 1 }, coinsCents: 0 },
        leftInDrawerCents: 10_000,
        checked: { pix: null, debit: 600, credit: null },
        note: null,
      },
      ANA,
      FRI_23H,
    );
    expect(closed.session.closing?.totals).toEqual({ pix: 0, debit: 600, credit: 0 });
  });

  it('acha a venda pelo dia e pelo produto; mostra o que já foi reembolsado', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const agua = createProduct(
      db,
      {
        name: 'Água Mineral 500ml',
        categoryId: null,
        priceCents: 300,
        refCost: 10_000,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        codes: [{ code: 'AGUA', factorMilli: 1000 }],
      },
      ANA,
      THU,
    ).id;
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const cocaSale = sell(db, {
      lines: [{ productId, code: UN, packs: 1, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 600 }],
    });
    const aguaSale = sell(db, {
      lines: [{ productId: agua, code: 'AGUA', packs: 1, unitPriceCents: 300 }],
      payments: [{ method: 'cash', amountCents: 300 }],
    });
    cancelSale(
      db,
      cocaSale,
      request({ refunds: [{ method: 'cash', amountCents: 600 }] }),
      ANA,
      FRI_23H,
    );
    expect(listSales(db, { product: 'coca lata', limit: 10 })).toEqual([
      expect.objectContaining({
        id: cocaSale,
        status: 'cancelled',
        refundedCents: 600,
        businessDate: '2026-12-18',
      }),
    ]);
    expect(listSales(db, { product: 'agua', limit: 10 }).map((sale) => sale.id)).toEqual([
      aguaSale,
    ]);
    expect(listSales(db, { product: UN, limit: 10 }).map((sale) => sale.id)).toEqual([cocaSale]);
    // O produto mudou de nome depois: a venda é achada pelos dois, o de agora e o que está
    // escrito nela.
    db.prepare("UPDATE products SET name = 'Bonafont', search_name = 'bonafont' WHERE id = ?").run(
      agua,
    );
    for (const typed of ['agua mineral', 'ÁGUA', 'bonafont', 'AGUA']) {
      expect(listSales(db, { product: typed, limit: 10 }).map((sale) => sale.id)).toEqual([
        aguaSale,
      ]);
    }
    expect(listSales(db, { product: 'agua coca', limit: 10 })).toEqual([]);
    expect(listSales(db, { businessDate: '2026-12-18', limit: 10 }).map((sale) => sale.id)).toEqual(
      [aguaSale, cocaSale],
    );
    expect(listSales(db, { businessDate: '2026-12-19', limit: 10 })).toEqual([]);
    expect(getSale(db, aguaSale)).toMatchObject({
      status: 'completed',
      refundedCents: 0,
      returns: [],
    });
  });
});

describe('volta ao saldo sem lote', () => {
  it('leva o custo pendente atual, não o da venda: não sobra custo fantasma', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db); // custo de referência R$ 3,00
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    // Venda A sem estoque: −2 sem lote, R$ 6,00 pelo custo de referência.
    const saleA = sell(db, {
      lines: [{ productId, code: UN, packs: 2, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 1200 }],
    });
    // A entrada a R$ 4,00 acerta o negativo da A; o custo de referência vira R$ 4,00.
    stockIn(db, productId, 2, 800, '2027-03-31', FRI_20H);
    // Venda B também sem estoque: −2 sem lote a R$ 8,00.
    sell(db, {
      lines: [{ productId, code: UN, packs: 2, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 1200 }],
    });
    // As latas da A voltam e cobrem o negativo da B.
    returnItems(
      db,
      saleA,
      {
        ...request({ refunds: [{ method: 'cash', amountCents: 1200 }] }),
        lines: [{ lineNo: 1, qtyMilli: 2000 }],
      },
      ANA,
      FRI_20H,
    );
    expect(productLedger(db, productId).lotless).toEqual({ qtyMilli: 0, costCents: 0 });
  });
});

describe('quantidade da devolução', () => {
  it('só unidades inteiras, também pela API', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
    const saleId = sell(db, {
      lines: [{ productId, code: UN, packs: 2, unitPriceCents: 600 }],
      payments: [{ method: 'cash', amountCents: 1200 }],
    });
    expectError(
      () =>
        returnItems(
          db,
          saleId,
          {
            ...request({ refunds: [{ method: 'cash', amountCents: 300 }] }),
            lines: [{ lineNo: 1, qtyMilli: 500 }],
          },
          ANA,
          FRI_20H,
        ),
      'RETURN_QTY_INVALID',
    );
  });
});
