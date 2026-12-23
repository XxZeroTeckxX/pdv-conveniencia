// Venda: finalização atômica e idempotente com FEFO, política de estoque, preço mudado e
// pagamentos.
import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/audit/audit.ts';
import { closeCash, getCashReport, openCash } from '../src/cash/sessions.ts';
import type { Database } from '../src/db/connection.ts';
import { createProduct, updateProduct, getProduct } from '../src/products/products.ts';
import { saleCatalog } from '../src/sales/catalog.ts';
import { checkSale, finalizeSale, getSale, listSales, type SaleInput } from '../src/sales/sales.ts';
import { updateSettings } from '../src/settings/settings.ts';
import { createEntry } from '../src/stock/entries.ts';
import { productLedger } from '../src/stock/ledger.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const ANA: Actor = { userId: null, name: 'Ana' };
const OWNER = { ...ANA, role: 'owner' as const };
// 18/12/2026 é sexta; a loja fica em UTC−3 e a sexta vai até as 02:00.
const THU = new Date('2026-12-17T15:00:00.000Z');
const FRI_18H = new Date('2026-12-18T21:00:00.000Z');
const FRI_20H = new Date('2026-12-18T23:00:00.000Z');
const SAT_01H = new Date('2026-12-19T04:00:00.000Z');
const UN = '7894900011517';
const FARDO = '17894900011514';

function coca(db: Database, overrides: { refCost?: number; tracksExpiry?: boolean } = {}): number {
  return createProduct(
    db,
    {
      name: 'Coca-Cola Lata 350ml',
      categoryId: null,
      priceCents: 600,
      refCost: overrides.refCost ?? 35_000,
      minStockMilli: 0,
      tracksExpiry: overrides.tracksExpiry ?? true,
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

/** Entrada de `units` unidades com validade, custo total `costCents`. */
function stockIn(
  db: Database,
  productId: number,
  units: number,
  costCents: number,
  expiryDate: string | null,
  at: Date = THU,
): void {
  createEntry(
    db,
    {
      note: null,
      lines: [{ productId, packCode: UN, packs: units, totalCostCents: costCents, expiryDate }],
    },
    ANA,
    at,
  );
}

function sale(productId: number, overrides: Partial<SaleInput> = {}): SaleInput {
  return {
    clientId: 'venda-cliente-0001',
    lines: [{ productId, code: UN, packs: 3, unitPriceCents: 600 }],
    payments: [{ method: 'cash', amountCents: 2000 }],
    ...overrides,
  };
}

function expectError(work: () => unknown, code: string): void {
  expect(work).toThrow(expect.objectContaining({ code }) as Error);
}

function count(db: Database, table: string): number {
  return (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function openFriday(db: Database, floatCents = 10_000): number {
  return openCash(db, { openingFloatCents: floatCents }, ANA, FRI_18H).session.id;
}

describe('finalizar a venda', () => {
  it('baixa FEFO, custo e preço congelados, pagamento com troco e o caixa somando', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2500, '2027-03-31'); // R$ 25,00 por 12
    stockIn(db, productId, 12, 3000, '2027-01-31'); // vence antes: sai primeiro
    const sessionId = openFriday(db);

    const result = finalizeSale(
      db,
      sale(productId, {
        lines: [{ productId, code: UN, packs: 15, unitPriceCents: 600 }],
        payments: [{ method: 'cash', amountCents: 10_000 }],
      }),
      ANA,
      FRI_20H,
    );
    expect(result.replayed).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(result.sale).toMatchObject({
      id: 1,
      cashSessionId: sessionId,
      businessDate: '2026-12-18',
      status: 'completed',
      actor: 'Ana',
      grossCents: 9000,
      totalCents: 9000,
      // 12 un do lote de R$ 30,00 + 3 de 12 do lote de R$ 25,00 (R$ 6,25)
      costCents: 3625,
      changeCents: 1000,
      items: [
        {
          lineNo: 1,
          code: UN,
          factorMilli: 1000,
          packs: 15,
          qtyMilli: 15_000,
          description: 'Coca-Cola Lata 350ml',
          unitPriceCents: 600,
          grossCents: 9000,
          netCents: 9000,
          costCents: 3625,
        },
      ],
      payments: [
        {
          method: 'cash',
          amountCents: 9000,
          tenderedCents: 10_000,
          changeCents: 1000,
          feeBps: 0,
          feeCents: 0,
        },
      ],
    });
    const ledger = productLedger(db, productId);
    expect(ledger.totalQtyMilli).toBe(9000);
    expect(ledger.lots.map((lot) => [lot.expiryDate, lot.qtyMilli])).toEqual([
      ['2027-03-31', 9000],
    ]);
    const links = db
      .prepare("SELECT count(*) AS n FROM stock_movements WHERE type = 'sale' AND sale_item_id = 1")
      .get() as { n: number };
    expect(links.n).toBe(2);

    const summary = getCashReport(db, sessionId, FRI_20H)?.summary;
    expect(summary).toMatchObject({
      cashReceivedCents: 10_000,
      changeCents: 1000,
      expectedCashCents: 19_000,
      salesByMethod: { cash: 9000, pix: 0, debit: 0, credit: 0 },
      salesCount: 1,
      salesTotalCents: 9000,
    });
  });

  it('fardo com preço próprio: baixa 12 unidades por fardo', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 24, 5000, '2027-01-31');
    openFriday(db);
    const { sale: done } = finalizeSale(
      db,
      sale(productId, {
        lines: [{ productId, code: FARDO, packs: 2, unitPriceCents: 6500 }],
        payments: [{ method: 'pix', amountCents: 13_000 }],
      }),
      ANA,
      FRI_20H,
    );
    expect(done.items[0]).toMatchObject({
      description: 'Coca-Cola Lata 350ml (Fardo 12)',
      factorMilli: 12_000,
      packs: 2,
      qtyMilli: 24_000,
      unitPriceCents: 6500,
      grossCents: 13_000,
      costCents: 5000,
    });
    expect(productLedger(db, productId).totalQtyMilli).toBe(0);
  });

  it('fardo sem nome de embalagem não aparece igual à unidade', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    db.prepare('UPDATE product_codes SET label = NULL WHERE code = ?').run(FARDO);
    stockIn(db, productId, 12, 2500, '2027-01-31');
    openFriday(db);
    const { sale: done } = finalizeSale(
      db,
      sale(productId, {
        lines: [{ productId, code: FARDO, packs: 1, unitPriceCents: 6500 }],
        payments: [{ method: 'pix', amountCents: 6500 }],
      }),
      ANA,
      FRI_20H,
    );
    expect(done.items[0]?.description).toBe('Coca-Cola Lata 350ml (Fardo com 12)');
  });

  it('pagamento misto com taxa congelada na hora da venda', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2500, '2027-01-31');
    const sessionId = openFriday(db);
    updateSettings(
      db,
      { paymentFeesBps: { cash: 0, pix: 0, debit: 199, credit: 349 } },
      OWNER,
      THU,
    );
    const { sale: done } = finalizeSale(
      db,
      sale(productId, {
        payments: [
          { method: 'debit', amountCents: 1000 },
          { method: 'cash', amountCents: 5000 },
        ],
      }),
      ANA,
      FRI_20H,
    );
    expect(done.payments).toEqual([
      {
        method: 'debit',
        amountCents: 1000,
        tenderedCents: 1000,
        changeCents: 0,
        feeBps: 199,
        feeCents: 20,
      },
      {
        method: 'cash',
        amountCents: 800,
        tenderedCents: 5000,
        changeCents: 4200,
        feeBps: 0,
        feeCents: 0,
      },
    ]);
    updateSettings(
      db,
      { paymentFeesBps: { cash: 0, pix: 0, debit: 500, credit: 500 } },
      OWNER,
      THU,
    );
    expect(getSale(db, done.id)?.payments[0]?.feeBps).toBe(199);
    expect(getCashReport(db, sessionId, FRI_20H)?.summary.salesByMethod).toEqual({
      cash: 800,
      pix: 0,
      debit: 1000,
      credit: 0,
    });
  });

  it('data do caixa depois da meia-noite: a venda conta na sexta', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2500, '2027-01-31');
    openFriday(db);
    const { sale: done } = finalizeSale(db, sale(productId), ANA, SAT_01H);
    expect(done.businessDate).toBe('2026-12-18');
  });

  it('sem caixa aberto, não vende', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    expectError(() => finalizeSale(db, sale(productId), ANA, FRI_20H), 'CASH_NOT_OPEN');
    openFriday(db);
    closeCash(
      db,
      {
        count: { notes: { '10000': 1 }, coinsCents: 0 },
        leftInDrawerCents: 10_000,
        checked: { pix: null, debit: null, credit: null },
        note: null,
      },
      ANA,
      FRI_20H,
    );
    expectError(() => finalizeSale(db, sale(productId), ANA, FRI_20H), 'CASH_NOT_OPEN');
    expect(count(db, 'sales')).toBe(0);
  });
});

describe('à prova de queda', () => {
  it('reenvio depois de gravar: devolve a mesma venda, sem duplicar venda, estoque nem caixa', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2500, '2027-01-31');
    const sessionId = openFriday(db);
    const first = finalizeSale(db, sale(productId), ANA, FRI_20H);
    const again = finalizeSale(db, sale(productId), ANA, SAT_01H);
    expect(again.replayed).toBe(true);
    expect(again.sale).toEqual(first.sale);
    expect(count(db, 'sales')).toBe(1);
    expect(count(db, 'sale_items')).toBe(1);
    expect(count(db, 'sale_payments')).toBe(1);
    expect(productLedger(db, productId).totalQtyMilli).toBe(9000);
    expect(getCashReport(db, sessionId, SAT_01H)?.summary.cashReceivedCents).toBe(2000);
  });

  it('o reenvio também avisa o que saiu sem estoque ou vencido', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const expired = createProduct(
      db,
      {
        name: 'Guaraná',
        categoryId: null,
        priceCents: 600,
        refCost: 20_000,
        minStockMilli: 0,
        tracksExpiry: true,
        expiryAlertDays: null,
        codes: [{ code: 'GUA', factorMilli: 1000 }],
      },
      ANA,
      THU,
    ).id;
    stockIn(db, productId, 2, 400, '2027-01-31');
    const old = { productId: expired, packCode: 'GUA', packs: 5, totalCostCents: 1000 };
    createEntry(
      db,
      { note: null, lines: [{ ...old, expiryDate: '2026-12-10' }] },
      ANA,
      new Date('2026-12-01T15:00:00Z'),
    );
    openFriday(db);
    const request = sale(productId, {
      lines: [
        { productId, code: UN, packs: 3, unitPriceCents: 600 },
        { productId: expired, code: null, packs: 1, unitPriceCents: 600 },
      ],
      payments: [{ method: 'cash', amountCents: 2400 }],
    });
    const first = finalizeSale(db, request, ANA, FRI_20H);
    expect(first.warnings.map((item) => [item.lineNo, item.warning])).toEqual([
      [1, 'no_stock'],
      [2, 'expired_only'],
    ]);
    const again = finalizeSale(db, request, ANA, FRI_20H);
    expect(again).toMatchObject({ replayed: true });
    expect(again.warnings).toEqual(first.warnings);
  });

  it('mesmo identificador com outro conteúdo é recusado', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2500, '2027-01-31');
    openFriday(db);
    finalizeSale(db, sale(productId), ANA, FRI_20H);
    expectError(
      () =>
        finalizeSale(
          db,
          sale(productId, { payments: [{ method: 'cash', amountCents: 5000 }] }),
          ANA,
          FRI_20H,
        ),
      'SALE_ID_REUSED',
    );
    expect(count(db, 'sales')).toBe(1);
  });

  it('falha no meio da gravação não deixa nada; o reenvio grava uma vez só', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2500, '2027-01-31');
    openFriday(db);
    const movementsBefore = count(db, 'stock_movements');
    // Falha injetada depois da venda, dos itens e da baixa de estoque, nos pagamentos.
    db.exec(
      "CREATE TEMP TRIGGER falha BEFORE INSERT ON sale_payments BEGIN SELECT RAISE(ABORT, 'falha injetada'); END",
    );
    expect(() => finalizeSale(db, sale(productId), ANA, FRI_20H)).toThrow(/falha injetada/);
    expect(count(db, 'sales')).toBe(0);
    expect(count(db, 'sale_items')).toBe(0);
    expect(count(db, 'stock_movements')).toBe(movementsBefore);
    expect(productLedger(db, productId).totalQtyMilli).toBe(12_000);

    db.exec('DROP TRIGGER temp.falha');
    expect(finalizeSale(db, sale(productId), ANA, FRI_20H).replayed).toBe(false);
    expect(count(db, 'sales')).toBe(1);
  });

  it('identificador fora do formato é recusado', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    openFriday(db);
    for (const clientId of ['curto', 'x'.repeat(65), 'com espaço 123']) {
      expectError(
        () => finalizeSale(db, sale(productId, { clientId }), ANA, FRI_20H),
        'SALE_CLIENT_ID_INVALID',
      );
    }
  });
});

describe('estoque na venda', () => {
  it('política "permitir": o que falta vira negativo com o custo de referência, com aviso', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    // A entrada deixa o custo de referência em R$ 2,00 por unidade.
    stockIn(db, productId, 2, 400, '2027-01-31');
    openFriday(db);
    const result = finalizeSale(
      db,
      sale(productId, {
        lines: [{ productId, code: UN, packs: 5, unitPriceCents: 600 }],
        payments: [{ method: 'cash', amountCents: 3000 }],
      }),
      ANA,
      FRI_20H,
    );
    expect(result.warnings).toEqual([
      { lineNo: 1, description: 'Coca-Cola Lata 350ml', warning: 'no_stock' },
    ]);
    // 2 un do lote (R$ 4,00) + 3 sem lote a R$ 2,00 (R$ 6,00)
    expect(result.sale.costCents).toBe(1000);
    const ledger = productLedger(db, productId);
    expect(ledger.totalQtyMilli).toBe(-3000);
    expect(ledger.lotless).toEqual({ qtyMilli: -3000, costCents: -600 });
  });

  it('política "bloquear": recusa e não grava nada', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 2, 400, '2027-01-31');
    openFriday(db);
    updateSettings(db, { stockPolicy: 'block' }, OWNER, THU);
    let caught: unknown;
    try {
      finalizeSale(db, sale(productId), ANA, FRI_20H);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: 'SALE_STOCK_INSUFFICIENT',
      details: {
        lines: [
          {
            index: 0,
            description: 'Coca-Cola Lata 350ml',
            shortfallMilli: 1000,
            warning: 'no_stock',
          },
        ],
      },
    });
    expect(count(db, 'sales')).toBe(0);
    expect(productLedger(db, productId).totalQtyMilli).toBe(2000);
    expect(checkSale(db, sale(productId).lines, FRI_20H).blocked).toBe(true);
  });

  it('lote vencido nunca sai na venda; aviso "consta como vencido"', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { refCost: 30_000 });
    // Entrou com validade 10/12, vendida em 18/12: vencido.
    stockIn(db, productId, 12, 2400, '2026-12-10', new Date('2026-12-01T15:00:00Z'));
    openFriday(db);
    const check = checkSale(db, sale(productId).lines, FRI_20H);
    expect(check.lines[0]).toMatchObject({ warning: 'expired_only', shortfallMilli: 3000 });
    const result = finalizeSale(db, sale(productId), ANA, FRI_20H);
    expect(result.warnings[0]?.warning).toBe('expired_only');
    const ledger = productLedger(db, productId);
    expect(ledger.lots).toEqual([
      { lotId: 1, expiryDate: '2026-12-10', qtyMilli: 12_000, costCents: 2400 },
    ]);
    expect(ledger.lotless.qtyMilli).toBe(-3000);
  });

  it('produto que deixou de controlar validade vende o que há, sem aviso', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { refCost: 30_000 });
    stockIn(db, productId, 12, 2400, '2026-12-10', new Date('2026-12-01T15:00:00Z'));
    openFriday(db);
    const track = db.prepare('UPDATE products SET tracks_expiry = ? WHERE id = ?');
    track.run(0, productId);
    expect(checkSale(db, sale(productId).lines, FRI_20H).lines[0]).toMatchObject({ warning: null });
    expect(finalizeSale(db, sale(productId), ANA, FRI_20H).warnings).toEqual([]);
    expect(productLedger(db, productId)).toMatchObject({
      lots: [{ expiryDate: null, qtyMilli: 9000 }],
      lotless: { qtyMilli: 0 },
    });
    // As datas voltam a valer se o controle for ligado de novo.
    track.run(1, productId);
    expect(productLedger(db, productId).lots).toMatchObject([{ expiryDate: '2026-12-10' }]);
  });

  it('duas linhas do mesmo produto descontam o mesmo lote em sequência', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openFriday(db);
    const { sale: done, warnings } = finalizeSale(
      db,
      sale(productId, {
        lines: [
          { productId, code: UN, packs: 6, unitPriceCents: 600 },
          { productId, code: null, packs: 6, unitPriceCents: 600 },
        ],
        payments: [{ method: 'cash', amountCents: 7200 }],
      }),
      ANA,
      FRI_20H,
    );
    expect(warnings).toEqual([]);
    expect(done.items.map((item) => [item.code, item.costCents])).toEqual([
      [UN, 1200],
      [null, 1200],
    ]);
    expect(productLedger(db, productId).totalQtyMilli).toBe(0);
  });
});

describe('preço, produto e pagamento conferidos', () => {
  it('preço mudou durante a venda: recusa com o preço novo; com ele, vende', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    openFriday(db);
    const product = getProduct(db, productId);
    if (product === null) throw new Error('produto sumiu');
    updateProduct(
      db,
      productId,
      {
        ...product,
        priceCents: 650,
        codes: product.codes.map((code) => ({
          code: code.code,
          factorMilli: code.factorMilli,
          label: code.label,
          ownPriceCents: code.ownPriceCents,
        })),
      },
      ANA,
      FRI_18H,
    );
    let caught: unknown;
    try {
      finalizeSale(db, sale(productId), ANA, FRI_20H);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: 'SALE_PRICE_CHANGED',
      details: { lines: [{ index: 0, productId, oldPriceCents: 600, newPriceCents: 650 }] },
    });
    expect(count(db, 'sales')).toBe(0);
    expect(checkSale(db, sale(productId).lines, FRI_20H)).toMatchObject({
      totalCents: 1950,
      lines: [{ unitPriceCents: 650, priceChanged: true }],
    });
    const done = finalizeSale(
      db,
      sale(productId, { lines: [{ productId, code: UN, packs: 3, unitPriceCents: 650 }] }),
      ANA,
      FRI_20H,
    );
    expect(done.sale.totalCents).toBe(1950);
  });

  it('produto desativado, código que não é do produto e linha inválida', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    openFriday(db);
    expectError(
      () =>
        finalizeSale(
          db,
          sale(productId, {
            lines: [{ productId, code: '7891000100103', packs: 1, unitPriceCents: 600 }],
          }),
          ANA,
          FRI_20H,
        ),
      'SALE_CODE_INVALID',
    );
    expectError(
      () =>
        finalizeSale(
          db,
          sale(productId, { lines: [{ productId, code: UN, packs: 0, unitPriceCents: 600 }] }),
          ANA,
          FRI_20H,
        ),
      'SALE_LINE_INVALID',
    );
    expectError(() => finalizeSale(db, sale(productId, { lines: [] }), ANA, FRI_20H), 'SALE_EMPTY');
    expectError(
      () =>
        finalizeSale(
          db,
          sale(productId, { lines: [{ productId: 999, code: null, packs: 1, unitPriceCents: 1 }] }),
          ANA,
          FRI_20H,
        ),
      'PRODUCT_NOT_FOUND',
    );
    const product = getProduct(db, productId);
    if (product === null) throw new Error('produto sumiu');
    updateProduct(
      db,
      productId,
      {
        ...product,
        active: false,
        codes: product.codes.map((code) => ({
          code: code.code,
          factorMilli: code.factorMilli,
          label: code.label,
          ownPriceCents: code.ownPriceCents,
        })),
      },
      ANA,
      FRI_18H,
    );
    expectError(() => finalizeSale(db, sale(productId), ANA, FRI_20H), 'PRODUCT_INACTIVE');
  });

  it('pagamento que não cobre, ou cartão acima do total, é recusado', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    openFriday(db);
    expectError(
      () =>
        finalizeSale(
          db,
          sale(productId, { payments: [{ method: 'cash', amountCents: 1799 }] }),
          ANA,
          FRI_20H,
        ),
      'PAYMENT_NOT_ENOUGH',
    );
    expectError(
      () =>
        finalizeSale(
          db,
          sale(productId, { payments: [{ method: 'credit', amountCents: 2000 }] }),
          ANA,
          FRI_20H,
        ),
      'PAYMENT_NON_CASH_EXCEEDS',
    );
    expect(count(db, 'sales')).toBe(0);
  });
});

describe('catálogo do caixa e lista de vendas', () => {
  it('primeira carga com os ativos; depois, só o que mudou (inclusive desativado)', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const full = saleCatalog(db, FRI_20H);
    expect(full.full).toBe(true);
    expect(full.products).toEqual([
      {
        id: productId,
        name: 'Coca-Cola Lata 350ml',
        active: true,
        priceCents: 600,
        codes: expect.arrayContaining([
          {
            code: UN,
            kind: 'barcode',
            factorMilli: 1000,
            label: null,
            priceCents: 600,
            ownPrice: false,
          },
          {
            code: FARDO,
            kind: 'barcode',
            factorMilli: 12_000,
            label: 'Fardo 12',
            priceCents: 6500,
            ownPrice: true,
          },
        ]) as unknown,
      },
    ]);
    expect(full.cursor).toBe(THU.toISOString());

    const product = getProduct(db, productId);
    if (product === null) throw new Error('produto sumiu');
    updateProduct(
      db,
      productId,
      {
        ...product,
        active: false,
        codes: product.codes.map((code) => ({
          code: code.code,
          factorMilli: code.factorMilli,
          label: code.label,
          ownPriceCents: code.ownPriceCents,
        })),
      },
      ANA,
      FRI_18H,
    );
    const delta = saleCatalog(db, FRI_20H, full.cursor);
    expect(delta.full).toBe(false);
    expect(delta.products.map((item) => [item.id, item.active])).toEqual([[productId, false]]);
    expect(delta.cursor).toBe(FRI_18H.toISOString());
    expect(saleCatalog(db, FRI_20H).products).toEqual([]);
  });

  it('relógio adiantado e depois acertado: o caixa volta a receber as mudanças', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const setPrice = (priceCents: number, at: Date): void => {
      const product = getProduct(db, productId);
      if (product === null) throw new Error('produto sumiu');
      updateProduct(db, productId, { ...product, priceCents }, ANA, at);
    };
    const wrong = new Date(FRI_18H.getTime() + 2 * 86_400_000);
    setPrice(650, wrong);
    // Já com a hora certa: o caixa carrega, e o preço muda depois.
    const { cursor } = saleCatalog(db, FRI_18H);
    expect(cursor).toBe(FRI_18H.toISOString());
    setPrice(700, FRI_20H);
    expect(saleCatalog(db, FRI_20H, cursor).products).toMatchObject([{ priceCents: 700 }]);
    // A tela que ficou aberta, com a hora errada: recebe a lista inteira.
    expect(saleCatalog(db, FRI_20H, wrong.toISOString())).toMatchObject({
      full: true,
      cursor: FRI_20H.toISOString(),
      products: [{ priceCents: 700 }],
    });
  });

  it('lista as vendas do caixa, da mais nova para a mais antiga', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    stockIn(db, productId, 12, 2400, '2027-01-31');
    const sessionId = openFriday(db);
    finalizeSale(db, sale(productId), ANA, FRI_20H);
    finalizeSale(
      db,
      sale(productId, {
        clientId: 'venda-cliente-0002',
        payments: [
          { method: 'pix', amountCents: 1000 },
          { method: 'cash', amountCents: 800 },
        ],
      }),
      ANA,
      FRI_20H,
    );
    expect(listSales(db, { cashSessionId: sessionId, limit: 10 })).toEqual([
      {
        id: 2,
        businessDate: '2026-12-18',
        at: FRI_20H.toISOString(),
        actor: 'Ana',
        status: 'completed',
        totalCents: 1800,
        refundedCents: 0,
        itemCount: 3, // três latas, uma linha
        methods: expect.arrayContaining(['pix', 'cash']) as unknown,
      },
      expect.objectContaining({ id: 1, methods: ['cash'] }),
    ]);
    expect(listSales(db, { limit: 10, beforeId: 2 }).map((item) => item.id)).toEqual([1]);
  });
});
