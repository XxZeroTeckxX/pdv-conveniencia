// Entradas, desfazer, ajustes e contagem.
import { countSurplus } from '@pdv/domain';
import { describe, expect, it } from 'vitest';
import { listAudit, type Actor } from '../src/audit/audit.ts';
import type { Database } from '../src/db/connection.ts';
import {
  createProduct,
  listPriceHistory,
  getProduct,
  updateProduct,
} from '../src/products/products.ts';
import { countStock, removeStock } from '../src/stock/adjustments.ts';
import {
  createEntry,
  getEntry,
  listEntries,
  undoEntry,
  type EntryLineInput,
} from '../src/stock/entries.ts';
import { insertMovement, productLedger } from '../src/stock/ledger.ts';
import { profitReport } from '../src/reports/profit.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const ANA: Actor = { userId: null, name: 'Ana' };
const NOW = new Date('2026-12-20T15:00:00.000Z'); // 20/12/2026 12:00 na loja
const LATER = new Date('2026-12-21T15:00:00.000Z');
const un = (units: number): number => units * 1000;

const COCA_UN = '7894900011517';
const COCA_FARDO = '17894900011514';

/** Coca com os códigos reais; com `internal`, um produto à parte com códigos internos. */
function coca(
  db: Database,
  overrides: { tracksExpiry?: boolean; refCost?: number; internal?: string } = {},
): number {
  const codes =
    overrides.internal === undefined
      ? [
          { code: COCA_UN, factorMilli: 1000 },
          { code: COCA_FARDO, factorMilli: 12_000 },
        ]
      : [{ code: overrides.internal, factorMilli: 1000 }];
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
      codes,
    },
    ANA,
    NOW,
  ).id;
}

function line(productId: number, overrides: Partial<EntryLineInput> = {}): EntryLineInput {
  return {
    productId,
    packCode: COCA_FARDO,
    packs: 2,
    totalCostCents: 5000,
    expiryDate: '2027-03-31',
    ...overrides,
  };
}

/** O que a venda grava quando não há estoque: negativo sem lote. */
function saleWithoutStock(db: Database, productId: number, units: number, costCents: number): void {
  insertMovement(
    db,
    { productId, lotId: null, type: 'sale', qtyMilli: -un(units), costCents: -costCents },
    ANA,
    NOW.toISOString(),
  );
}

function balance(db: Database, productId: number): number {
  return productLedger(db, productId).totalQtyMilli / 1000;
}

function actions(db: Database): string[] {
  return listAudit(db).map((entry) => entry.action);
}

describe('entrada de mercadoria', () => {
  it('cada linha vira um lote; o fardo vale pelo tamanho dele', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const entry = createEntry(
      db,
      {
        note: '  Distribuidora   Silva ',
        lines: [
          line(productId),
          line(productId, {
            packCode: COCA_UN,
            packs: 6,
            totalCostCents: 1800,
            expiryDate: '2027-01-15',
          }),
        ],
      },
      ANA,
      NOW,
    );
    expect(entry).toMatchObject({
      note: 'Distribuidora Silva',
      actor: 'Ana',
      canUndo: true,
      totalCostCents: 6800,
      reversedAt: null,
    });
    expect(
      entry.lines.map((l) => [
        l.packCode,
        l.packs,
        l.qtyMilli / 1000,
        l.totalCostCents,
        l.expiryDate,
      ]),
    ).toEqual([
      [COCA_FARDO, 2, 24, 5000, '2027-03-31'],
      [COCA_UN, 6, 6, 1800, '2027-01-15'],
    ]);
    expect(balance(db, productId)).toBe(30);
    expect(productLedger(db, productId).lots.map((lot) => lot.costCents)).toEqual([5000, 1800]);
    expect(
      listEntries(db).map((summary) => [summary.id, summary.lineCount, summary.totalCostCents]),
    ).toEqual([[entry.id, 2, 6800]]);
    expect(actions(db)).toContain('stock_entry_created');
  });

  it('o custo de referência vira o desta entrada (média das linhas), com histórico', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const entry = createEntry(
      db,
      {
        note: null,
        lines: [
          line(productId),
          line(productId, { packCode: null, packs: 6, totalCostCents: 1300 }),
        ],
      },
      ANA,
      NOW,
    );
    // (R$ 50,00 + R$ 13,00) ÷ 30 un = R$ 2,10
    expect(getProduct(db, productId)?.refCost).toBe(21_000);
    expect(listPriceHistory(db, productId)[0]).toMatchObject({
      field: 'cost',
      oldValue: 35_000,
      newValue: 21_000,
      actor: 'Ana',
    });
    const audit = listAudit(db).find((item) => item.action === 'stock_entry_created');
    expect(audit?.details).toMatchObject({
      costUpdates: [{ productId, from: 35_000, to: 21_000 }],
    });
    expect(entry.lines).toHaveLength(2);

    // Mesmo custo: nada no histórico.
    const before = listPriceHistory(db, productId).length;
    createEntry(
      db,
      { note: null, lines: [line(productId, { packs: 1, totalCostCents: 2520 })] },
      ANA,
      NOW,
    );
    expect(listPriceHistory(db, productId)).toHaveLength(before);
  });

  it('recusa linha fora das regras', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const plain = coca(db, { tracksExpiry: false, internal: 'PLAIN' });
    const other = createProduct(
      db,
      {
        name: 'Outro',
        categoryId: null,
        priceCents: 100,
        refCost: 0,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        codes: [{ code: 'OUTRO', factorMilli: 1000 }],
      },
      ANA,
      NOW,
    ).id;
    const cases: [EntryLineInput, string][] = [
      [line(productId, { expiryDate: null }), 'ENTRY_EXPIRY_REQUIRED'],
      [line(productId, { expiryDate: '2027-02-30' }), 'ENTRY_EXPIRY_INVALID'],
      [line(productId, { expiryDate: '2026-12-19' }), 'ENTRY_EXPIRY_PAST'],
      [line(plain, { packCode: null, expiryDate: '2027-01-01' }), 'ENTRY_EXPIRY_NOT_TRACKED'],
      [line(productId, { packCode: 'OUTRO' }), 'ENTRY_CODE_INVALID'],
      [line(productId, { packs: 0 }), 'ENTRY_QTY_INVALID'],
      [line(productId, { packs: 1.5 }), 'ENTRY_QTY_INVALID'],
      [line(productId, { packs: 900 }), 'ENTRY_QTY_INVALID'], // 900 × 12 > 10 mil unidades
      [line(productId, { totalCostCents: -1 }), 'ENTRY_COST_INVALID'],
      [line(9999), 'PRODUCT_NOT_FOUND'],
    ];
    for (const [input, code] of cases) {
      expect(() => createEntry(db, { note: null, lines: [input] }, ANA, NOW), code).toThrow(
        expect.objectContaining({ code }),
      );
    }
    // A validade que vence hoje ainda vale.
    createEntry(
      db,
      { note: null, lines: [line(productId, { expiryDate: '2026-12-20' })] },
      ANA,
      NOW,
    );

    updateProduct(
      db,
      other,
      {
        name: 'Outro',
        categoryId: null,
        priceCents: 100,
        refCost: 0,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        active: false,
        codes: [{ code: 'OUTRO', factorMilli: 1000 }],
      },
      ANA,
      NOW,
    );
    expect(() =>
      createEntry(
        db,
        { note: null, lines: [line(other, { packCode: null, expiryDate: null })] },
        ANA,
        NOW,
      ),
    ).toThrow(expect.objectContaining({ code: 'PRODUCT_INACTIVE' }));
    expect(() => createEntry(db, { note: null, lines: [] }, ANA, NOW)).toThrow(
      expect.objectContaining({ code: 'ENTRY_EMPTY' }),
    );
    // Uma linha errada não grava nenhuma.
    expect(() =>
      createEntry(
        db,
        { note: null, lines: [line(productId), line(productId, { packs: 0 })] },
        ANA,
        NOW,
      ),
    ).toThrow();
    expect(listEntries(db)).toHaveLength(1);
  });
});

describe('regularização do saldo negativo', () => {
  it('a entrada cobre o negativo e o saldo sem lote volta a zero', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    saleWithoutStock(db, productId, 5, 1750); // 5 × R$ 3,50 (custo de referência)
    expect(balance(db, productId)).toBe(-5);

    const entry = createEntry(
      db,
      { note: null, lines: [line(productId, { packs: 1, totalCostCents: 2400 })] },
      ANA,
      NOW,
    );
    const ledger = productLedger(db, productId);
    expect(ledger.lotless).toEqual({ qtyMilli: 0, costCents: 0 });
    expect(ledger.totalQtyMilli).toBe(un(7));
    // O lote cede 5 de 12 pelo custo proporcional: R$ 24,00 × 5 ÷ 12 = R$ 10,00.
    expect(ledger.lots).toEqual([
      { lotId: entry.lines[0]?.lotId, expiryDate: '2027-03-31', qtyMilli: un(7), costCents: 1400 },
    ]);
    // O que já tinha sido vendido não impede desfazer.
    expect(getEntry(db, entry.id)).toMatchObject({
      canUndo: true,
      lines: [{ settledMilli: un(5) }],
    });
    expect(
      listAudit(db).find((item) => item.action === 'stock_entry_created')?.details,
    ).toMatchObject({
      settlements: [{ productId, qtyMilli: un(5) }],
    });
  });

  it('entrada menor que o negativo regulariza só uma parte', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    saleWithoutStock(db, productId, 20, 7000);
    createEntry(
      db,
      { note: null, lines: [line(productId, { packs: 1, totalCostCents: 2400 })] },
      ANA,
      NOW,
    );
    const ledger = productLedger(db, productId);
    expect(ledger.lots).toEqual([]);
    // Faltam 8 de 20: o pendente fica com 8/20 do custo.
    expect(ledger.lotless).toEqual({ qtyMilli: -un(8), costCents: -2800 });
    expect(ledger.totalQtyMilli).toBe(-un(8));
  });
});

describe('desfazer entrada', () => {
  it('grava a saída inversa, marca a entrada e devolve o custo de referência', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const entry = createEntry(db, { note: null, lines: [line(productId)] }, ANA, NOW);
    expect(getProduct(db, productId)?.refCost).toBe(20_833);

    const undone = undoEntry(db, entry.id, { userId: null, name: 'Bia' }, LATER);
    expect(undone).toMatchObject({
      reversedBy: 'Bia',
      reversedAt: LATER.toISOString(),
      canUndo: false,
    });
    expect(balance(db, productId)).toBe(0);
    expect(productLedger(db, productId).lots).toEqual([]);
    expect(getProduct(db, productId)?.refCost).toBe(35_000);
    expect(listPriceHistory(db, productId)[0]).toMatchObject({
      field: 'cost',
      oldValue: 20_833,
      newValue: 35_000,
      actor: 'Bia',
    });
    expect(actions(db)).toContain('stock_entry_reversed');

    expect(() => undoEntry(db, entry.id, ANA, LATER)).toThrow(
      expect.objectContaining({ code: 'ENTRY_ALREADY_REVERSED' }),
    );
  });

  it('não desfaz se algo da entrada já saiu', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const entry = createEntry(db, { note: null, lines: [line(productId)] }, ANA, NOW);
    removeStock(db, { productId, reason: 'breakage', qtyMilli: un(1), note: null }, ANA, NOW);
    expect(getEntry(db, entry.id)?.canUndo).toBe(false);
    expect(() => undoEntry(db, entry.id, ANA, LATER)).toThrow(
      expect.objectContaining({ code: 'ENTRY_IN_USE' }),
    );
    expect(balance(db, productId)).toBe(23);
  });

  it('custo mudado à mão depois da entrada fica como está', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const entry = createEntry(db, { note: null, lines: [line(productId)] }, ANA, NOW);
    const product = getProduct(db, productId);
    if (product === null) throw new Error('sem produto');
    updateProduct(
      db,
      productId,
      {
        name: product.name,
        categoryId: null,
        priceCents: product.priceCents,
        refCost: 22_000,
        minStockMilli: 0,
        tracksExpiry: true,
        expiryAlertDays: null,
        active: true,
        codes: product.codes.map((code) => ({ code: code.code, factorMilli: code.factorMilli })),
      },
      ANA,
      NOW,
    );
    undoEntry(db, entry.id, ANA, LATER);
    expect(getProduct(db, productId)?.refCost).toBe(22_000);
  });
});

describe('ajustes (perda, quebra, vencimento)', () => {
  function stocked(db: Database): { productId: number; expiredLot: number; goodLot: number } {
    const productId = coca(db);
    const entry = createEntry(
      db,
      {
        note: null,
        lines: [
          line(productId, {
            packCode: null,
            packs: 3,
            totalCostCents: 900,
            expiryDate: '2026-12-21',
          }),
          line(productId, {
            packCode: null,
            packs: 10,
            totalCostCents: 3000,
            expiryDate: '2027-06-30',
          }),
        ],
      },
      ANA,
      NOW,
    );
    return {
      productId,
      expiredLot: entry.lines[0]?.lotId ?? 0,
      goodLot: entry.lines[1]?.lotId ?? 0,
    };
  }

  it('motivo é obrigatório', () => {
    const { db } = freshAppDatabase();
    const { productId } = stocked(db);
    for (const reason of ['', 'sumiu', 'inventory']) {
      expect(() =>
        removeStock(db, { productId, reason, qtyMilli: un(1), note: null }, ANA, NOW),
      ).toThrow(expect.objectContaining({ code: 'ADJUSTMENT_REASON_REQUIRED' }));
    }
    expect(balance(db, productId)).toBe(13);
  });

  it('da validade escolhida, com custo proporcional e auditoria', () => {
    const { db } = freshAppDatabase();
    const { productId, goodLot } = stocked(db);
    const result = removeStock(
      db,
      {
        productId,
        reason: 'breakage',
        qtyMilli: un(4),
        expiryDate: '2027-06-30',
        note: 'caiu da prateleira',
      },
      ANA,
      NOW,
    );
    expect(result).toMatchObject({ reason: 'breakage', changeMilli: -un(4), balanceMilli: un(9) });
    expect(productLedger(db, productId).lots.find((lot) => lot.lotId === goodLot)).toMatchObject({
      qtyMilli: un(6),
      costCents: 1800,
    });
    const audit = listAudit(db).find((item) => item.action === 'stock_adjusted');
    expect(audit?.details).toMatchObject({
      reason: 'breakage',
      qtyMilli: -un(4),
      note: 'caiu da prateleira',
    });
  });

  it('no automático, o vencido sai primeiro; baixar um lote vencido inteiro', () => {
    const { db } = freshAppDatabase();
    const { productId, expiredLot, goodLot } = stocked(db);
    // Dois dias depois, o lote de 21/12 venceu.
    const twoDaysLater = new Date('2026-12-22T15:00:00.000Z');
    removeStock(db, { productId, reason: 'loss', qtyMilli: un(4), note: null }, ANA, twoDaysLater);
    const lots = productLedger(db, productId).lots;
    expect(lots.find((lot) => lot.lotId === expiredLot)).toBeUndefined();
    expect(lots.find((lot) => lot.lotId === goodLot)?.qtyMilli).toBe(un(9));
  });

  it('não deixa ficar negativo; quantidade inteira; validade que não há é recusada', () => {
    const { db } = freshAppDatabase();
    const { productId } = stocked(db);
    expect(() =>
      removeStock(db, { productId, reason: 'loss', qtyMilli: un(14), note: null }, ANA, NOW),
    ).toThrow(/Só há 13 de Coca/);
    expect(() =>
      removeStock(db, { productId, reason: 'loss', qtyMilli: 1500, note: null }, ANA, NOW),
    ).toThrow(expect.objectContaining({ code: 'ADJUSTMENT_QTY_INVALID' }));
    for (const expiryDate of ['2027-03-31', null]) {
      expect(() =>
        removeStock(
          db,
          { productId, reason: 'loss', qtyMilli: un(1), expiryDate, note: null },
          ANA,
          NOW,
        ),
      ).toThrow(expect.objectContaining({ code: 'LOT_NOT_AVAILABLE' }));
    }
  });

  it('estoque zerado: tudo baixado, nenhum lote com saldo', () => {
    const { db } = freshAppDatabase();
    const { productId } = stocked(db);
    removeStock(db, { productId, reason: 'loss', qtyMilli: un(13), note: null }, ANA, NOW);
    expect(productLedger(db, productId)).toEqual({
      lots: [],
      lotless: { qtyMilli: 0, costCents: 0 },
      totalQtyMilli: 0,
    });
    // O custo saiu inteiro, sem centavo sobrando.
    const cost = db
      .prepare('SELECT SUM(cost_cents) AS cost FROM stock_movements WHERE product_id = ?')
      .get(productId);
    expect(cost).toEqual({ cost: 0 });
  });
});

describe('contagem (inventário)', () => {
  it('contou menos: sai dos lotes, vencidos primeiro', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    createEntry(
      db,
      {
        note: null,
        lines: [
          line(productId, {
            packCode: null,
            packs: 3,
            totalCostCents: 900,
            expiryDate: '2026-12-21',
          }),
          line(productId, {
            packCode: null,
            packs: 10,
            totalCostCents: 3000,
            expiryDate: '2027-06-30',
          }),
        ],
      },
      ANA,
      NOW,
    );
    const result = countStock(
      db,
      { productId, countedQtyMilli: un(8), expiryDate: null, note: 'contagem de domingo' },
      ANA,
      new Date('2026-12-23T15:00:00.000Z'),
    );
    expect(result).toMatchObject({ reason: 'inventory', changeMilli: -un(5), balanceMilli: un(8) });
    expect(productLedger(db, productId).lots.map((lot) => lot.qtyMilli / 1000)).toEqual([8]);
    expect(actions(db)).toContain('stock_counted');
  });

  it('contou mais: as unidades a mais viram lote com o custo de referência e a validade informada', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { refCost: 20_833 });
    expect(() =>
      countStock(db, { productId, countedQtyMilli: un(3), expiryDate: null, note: null }, ANA, NOW),
    ).toThrow(expect.objectContaining({ code: 'COUNT_EXPIRY_REQUIRED' }));
    countStock(
      db,
      { productId, countedQtyMilli: un(3), expiryDate: '2027-02-01', note: null },
      ANA,
      NOW,
    );
    expect(productLedger(db, productId).lots).toEqual([
      expect.objectContaining({ expiryDate: '2027-02-01', qtyMilli: un(3), costCents: 625 }),
    ]);
  });

  it('com negativo pendente: o negativo volta a zero e o estoque fica igual ao contado', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { tracksExpiry: false });
    saleWithoutStock(db, productId, 4, 1400);
    countStock(db, { productId, countedQtyMilli: un(2), expiryDate: null, note: null }, ANA, NOW);
    const ledger = productLedger(db, productId);
    expect(ledger.lotless).toEqual({ qtyMilli: 0, costCents: 0 });
    expect(ledger.totalQtyMilli).toBe(un(2));
  });

  it('contagem que confere fica registrada, sem movimentação', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { tracksExpiry: false });
    createEntry(db, { note: null, lines: [line(productId, { expiryDate: null })] }, ANA, NOW);
    const before = db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get();
    const result = countStock(
      db,
      { productId, countedQtyMilli: un(24), expiryDate: null, note: null },
      ANA,
      NOW,
    );
    expect(result.changeMilli).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get()).toEqual(before);
    expect(
      db.prepare('SELECT counted_qty_milli, previous_qty_milli FROM stock_adjustments').get(),
    ).toEqual({
      counted_qty_milli: un(24),
      previous_qty_milli: un(24),
    });
  });
});

describe('valores fora do limite recusados com mensagem', () => {
  it('entrada com custo por unidade acima de R$ 100.000', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    expect(() =>
      createEntry(
        db,
        {
          note: null,
          lines: [line(productId, { packCode: COCA_UN, packs: 1, totalCostCents: 15_000_000 })],
        },
        ANA,
        NOW,
      ),
    ).toThrow(expect.objectContaining({ code: 'ENTRY_COST_INVALID' }) as Error);
  });

  it('validade inexistente nas unidades a mais da contagem', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    expect(() =>
      countStock(
        db,
        { productId, countedQtyMilli: un(3), expiryDate: '2027-02-30', note: null },
        ANA,
        NOW,
      ),
    ).toThrow(expect.objectContaining({ code: 'COUNT_EXPIRY_INVALID' }) as Error);
  });
});

describe('desfazer entrada e o custo de referência', () => {
  const enter = (db: Database, productId: number, total: number) =>
    createEntry(db, { note: null, lines: [line(productId, { totalCostCents: total })] }, ANA, NOW);

  it('nota lançada duas vezes: desfazer a primeira deixa o custo da segunda, que vale', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { refCost: 24_000 }); // R$ 2,40
    const first = enter(db, productId, 6000); // 2 fardos de 12 por R$ 60: R$ 2,50
    enter(db, productId, 6000); // a mesma nota de novo: mesmo custo
    undoEntry(db, first.id, ANA, LATER);
    expect(getProduct(db, productId)?.refCost).toBe(25_000);
  });

  it('desfazer as duas, a mais nova primeiro: volta o custo de antes delas', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { refCost: 24_000 }); // A = R$ 2,40
    const first = enter(db, productId, 6000); // B = R$ 2,50
    const second = enter(db, productId, 7200); // C = R$ 3,00
    undoEntry(db, second.id, ANA, LATER);
    expect(getProduct(db, productId)?.refCost).toBe(25_000);
    undoEntry(db, first.id, ANA, LATER);
    expect(getProduct(db, productId)?.refCost).toBe(24_000);
  });
});

describe('desfazer a entrada que acertou o vendido sem estoque', () => {
  const settled = (db: Database, day: string): number =>
    profitReport(db, { from: day, to: day }).totals.settlementCents;
  const enter = (db: Database, productId: number, totalCostCents: number, now = NOW) =>
    createEntry(
      db,
      { note: null, lines: [line(productId, { packs: 1, totalCostCents })] },
      ANA,
      now,
    );

  it('volta tudo ao que era antes dela, e o lucro também, no dia em que foi desfeita', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    saleWithoutStock(db, productId, 5, 1750);
    const before = productLedger(db, productId);
    const wrong = enter(db, productId, 46_080); // o custo do fardo na lata: R$ 38,40 cada
    expect(settled(db, '2026-12-20')).toBe(1750 - 19_200);
    expect(undoEntry(db, wrong.id, ANA, LATER)).toMatchObject({
      canUndo: false,
      lines: [{ settledMilli: 0 }],
    });
    expect(productLedger(db, productId)).toEqual(before);
    expect(getProduct(db, productId)?.refCost).toBe(35_000);
    // O dia já visto não muda; a diferença se desfaz no dia do acerto.
    expect(settled(db, '2026-12-20')).toBe(1750 - 19_200);
    expect(settled(db, '2026-12-21')).toBe(19_200 - 1750);
    enter(db, productId, 3840, LATER);
    expect(productLedger(db, productId)).toMatchObject({
      lotless: { qtyMilli: 0, costCents: 0 },
      lots: [{ qtyMilli: un(7), costCents: 2240 }],
    });
  });

  it('com a entrada certa já lançada, é ela que acerta, e ainda se desfaz', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    saleWithoutStock(db, productId, 5, 1750);
    const wrong = enter(db, productId, 46_080);
    const right = enter(db, productId, 3840);
    undoEntry(db, wrong.id, ANA, LATER);
    expect(productLedger(db, productId)).toEqual({
      lots: [
        {
          lotId: right.lines[0]?.lotId,
          expiryDate: '2027-03-31',
          qtyMilli: un(7),
          costCents: 2240,
        },
      ],
      lotless: { qtyMilli: 0, costCents: 0 },
      totalQtyMilli: un(7),
    });
    expect(getProduct(db, productId)?.refCost).toBe(32_000);
    expect(settled(db, '2026-12-20') + settled(db, '2026-12-21')).toBe(1750 - 1600);
    undoEntry(db, right.id, ANA, LATER);
    expect(productLedger(db, productId)).toEqual({
      lots: [],
      lotless: { qtyMilli: -un(5), costCents: -1750 },
      totalQtyMilli: -un(5),
    });
  });

  it('se algo saiu dela depois, continua sem desfazer', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    saleWithoutStock(db, productId, 5, 1750);
    const entry = enter(db, productId, 3840);
    removeStock(db, { productId, reason: 'breakage', qtyMilli: un(1), note: null }, ANA, NOW);
    expect(getEntry(db, entry.id)?.canUndo).toBe(false);
    expect(() => undoEntry(db, entry.id, ANA, LATER)).toThrow(
      expect.objectContaining({ code: 'ENTRY_IN_USE' }),
    );
  });
});

describe('desfazer entrada com o relógio acertado no meio', () => {
  const at = (time: string): Date => new Date(`2026-12-20T${time}:00.000Z`);
  const enter = (db: Database, productId: number, totalCostCents: number, now: Date) =>
    createEntry(
      db,
      { note: null, lines: [line(productId, { packCode: COCA_UN, packs: 10, totalCostCents })] },
      ANA,
      now,
    );
  const typeCost = (db: Database, productId: number, refCost: number, now: Date): void => {
    const product = getProduct(db, productId);
    if (product === null) throw new Error('sem produto');
    updateProduct(db, productId, { ...product, refCost }, ANA, now);
  };

  it('o custo digitado com o relógio adiantado não segura o da entrada errada', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    typeCost(db, productId, 50_000, at('18:50'));
    enter(db, productId, 6000, at('18:00'));
    const wrong = enter(db, productId, 60_000, at('18:10'));
    undoEntry(db, wrong.id, ANA, at('18:15'));
    expect(getProduct(db, productId)?.refCost).toBe(60_000);
  });

  it('o custo digitado com o relógio atrasado não se perde', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    enter(db, productId, 4000, at('17:30'));
    const entry = enter(db, productId, 6000, at('18:00'));
    typeCost(db, productId, 50_000, at('17:20'));
    undoEntry(db, entry.id, ANA, at('18:30'));
    expect(getProduct(db, productId)?.refCost).toBe(50_000);
  });
});

describe('o estoque que a loja já tinha', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const count = (db: Database, productId: number, units: number, days = 0) =>
    countStock(
      db,
      { productId, countedQtyMilli: un(units), expiryDate: null, note: null },
      ANA,
      new Date(NOW.getTime() + days * DAY),
    );
  const profit = (db: Database) => {
    const { totals } = profitReport(db, { from: '2026-12-20', to: '2027-03-31' });
    return { ganho: totals.gainsCents, perda: totals.lossesCents, lucro: totals.resultCents };
  };
  const nothing = { ganho: 0, perda: 0, lucro: 0 };
  const enter = (db: Database, productId: number, packs: number, totalCostCents: number) =>
    createEntry(
      db,
      {
        note: null,
        lines: [line(productId, { packCode: COCA_UN, packs, totalCostCents, expiryDate: null })],
      },
      ANA,
      NOW,
    );

  it('contado pela primeira vez, não é lucro; corrigir a contagem no primeiro mês, também não', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { tracksExpiry: false, refCost: 9500 });
    saleWithoutStock(db, productId, 2, 190);
    expect(count(db, productId, 20)).toMatchObject({ opening: true, balanceMilli: un(20) });
    expect(profit(db)).toEqual(nothing);
    expect(count(db, productId, 200, 3).opening).toBe(true); // dedo a mais
    expect(count(db, productId, 24, 29).opening).toBe(true);
    expect(profit(db)).toEqual(nothing);
    expect(productLedger(db, productId).lots.reduce((sum, lot) => sum + lot.costCents, 0)).toBe(
      24 * 95,
    );
    // Depois do primeiro mês, falta é perda e sobra é ganho, como sempre.
    expect(count(db, productId, 22, 31).opening).toBe(false);
    expect(count(db, productId, 23, 32).opening).toBe(false);
    expect(profit(db)).toEqual({ ganho: 95, perda: 190, lucro: -95 });
  });

  it('com entrada lançada antes, a primeira contagem que acha mais também é a do que já havia', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { tracksExpiry: false });
    enter(db, productId, 24, 7200);
    expect(count(db, productId, 34).opening).toBe(true);
    expect(profit(db)).toEqual(nothing);

    // A primeira que acha menos é falta: o que se sabe veio das entradas.
    const other = coca(db, { tracksExpiry: false, internal: 'OUTRA' });
    createEntry(
      db,
      {
        note: null,
        lines: [
          line(other, { packCode: 'OUTRA', packs: 10, totalCostCents: 3000, expiryDate: null }),
        ],
      },
      ANA,
      NOW,
    );
    expect(count(db, other, 8).opening).toBe(false);
    expect(count(db, other, 9).opening).toBe(false);
    expect(profit(db)).toEqual({ ganho: 300, perda: 600, lucro: -300 });
  });

  it('a entrada desfeita não conta como entrada', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { tracksExpiry: false });
    expect(count(db, productId, 0).opening).toBe(false); // nada a acertar
    undoEntry(db, enter(db, productId, 24, 7200).id, ANA, NOW);
    expect(count(db, productId, 20).opening).toBe(true);
    expect(profit(db)).toEqual(nothing);
  });

  it('o custo digitado depois vale para o que entrou contado', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { tracksExpiry: false, refCost: 0 });
    count(db, productId, 48);
    const product = getProduct(db, productId);
    if (product === null) throw new Error('sem produto');
    updateProduct(db, productId, { ...product, refCost: 30_800 }, ANA, LATER);
    expect(productLedger(db, productId).lots).toMatchObject([
      { qtyMilli: un(48), costCents: 14_784 },
    ]);
    expect(profit(db)).toEqual(nothing);
    // Mudar um custo que já existia não mexe no que está na prateleira.
    const saved = getProduct(db, productId);
    if (saved === null) throw new Error('sem produto');
    updateProduct(db, productId, { ...saved, refCost: 40_000 }, ANA, LATER);
    expect(productLedger(db, productId).lots).toMatchObject([{ costCents: 14_784 }]);
  });

  it('o custo que vem com a primeira nota também; o que veio de graça fica de graça', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { tracksExpiry: false, refCost: 0 });
    enter(db, productId, 6, 0); // brinde
    count(db, productId, 16);
    removeStock(db, { productId, reason: 'breakage', qtyMilli: un(8), note: null }, ANA, NOW);
    enter(db, productId, 24, 7200); // R$ 3,00 cada
    expect(productLedger(db, productId).lots).toMatchObject([
      { qtyMilli: un(8), costCents: 2400 },
      { qtyMilli: un(24), costCents: 7200 },
    ]);
    enter(db, productId, 6, 0);
    expect(productLedger(db, productId).lots[2]).toMatchObject({ qtyMilli: un(6), costCents: 0 });
  });
});

describe('contagem com negativo pendente e lote vencido', () => {
  it('a contagem que confere com o saldo não lança perda: o negativo sai do lote', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db, { refCost: 30_000 }); // R$ 3,00 de referência
    // Lote de 5 latas a R$ 2,00 que vence hoje; amanhã ele está vencido na prateleira.
    createEntry(
      db,
      {
        note: null,
        lines: [
          line(productId, {
            packCode: COCA_UN,
            packs: 5,
            totalCostCents: 1000,
            expiryDate: '2026-12-20',
          }),
        ],
      },
      ANA,
      NOW,
    );
    // A venda pula o lote vencido: 3 latas viram negativo sem lote, a R$ 3,00.
    saleWithoutStock(db, productId, 3, 900);
    expect(balance(db, productId)).toBe(2);
    // O dono conta as 2 que estão na prateleira: confere com o saldo.
    countStock(db, { productId, countedQtyMilli: un(2), expiryDate: null, note: null }, ANA, LATER);
    const ledger = productLedger(db, productId);
    expect(ledger.lotless).toEqual({ qtyMilli: 0, costCents: 0 });
    expect(ledger.lots.map((lot) => [lot.qtyMilli, lot.costCents])).toEqual([[un(2), 400]]);
    // Nenhuma perda: as 3 latas já tinham custo na venda.
    const losses = db
      .prepare(
        "SELECT count(*) AS n FROM stock_movements WHERE type = 'adjustment' AND lot_id IS NOT NULL",
      )
      .get() as { n: number };
    expect(losses.n).toBe(0);
    // No lucro do dia da contagem: sem perda; as 3 latas custaram R$ 6,00 e a venda gravou
    // R$ 9,00 (referência): a diferença de custo é +R$ 3,00.
    expect(profitReport(db, { from: '2026-12-21', to: '2026-12-21' }).totals).toMatchObject({
      adjustmentLossCents: 0,
      settlementCents: 300,
    });
  });
});

describe('reenvio da entrada depois de a resposta se perder', () => {
  it('o mesmo pedido devolve a entrada já gravada, sem somar de novo no estoque', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const input = { clientId: 'entrada-0001', note: 'Nota 1', lines: [line(productId)] };
    const first = createEntry(db, input, ANA, NOW);
    expect(createEntry(db, input, ANA, LATER)).toEqual(first);
    expect(listEntries(db)).toHaveLength(1);
    expect(balance(db, productId)).toBe(24);

    // Outro conteúdo com o mesmo identificador: não grava nem finge que gravou.
    expect(() =>
      createEntry(db, { ...input, lines: [line(productId, { packs: 3 })] }, ANA, LATER),
    ).toThrow(expect.objectContaining({ code: 'ENTRY_REQUEST_REUSED', status: 409 }));
    expect(() => createEntry(db, { ...input, note: 'Nota 2' }, ANA, LATER)).toThrow(
      expect.objectContaining({ code: 'ENTRY_REQUEST_REUSED' }),
    );
    // O reenvio não confere de novo as regras: a validade pode ter passado no meio.
    expect(createEntry(db, input, ANA, new Date('2027-06-01T15:00:00.000Z')).id).toBe(first.id);
    createEntry(db, { ...input, clientId: 'entrada-0002' }, ANA, LATER);
    expect(balance(db, productId)).toBe(48);
  });
});

describe('regularização do negativo com duas validades', () => {
  it('o que vence antes cobre primeiro, em qualquer ordem das linhas', () => {
    for (const order of [
      ['2027-02-10', '2027-01-05'],
      ['2027-01-05', '2027-02-10'],
    ]) {
      const { db } = freshAppDatabase();
      const productId = coca(db);
      saleWithoutStock(db, productId, 30, 10_500);
      createEntry(
        db,
        {
          note: null,
          lines: order.map((expiryDate) =>
            line(productId, { packCode: COCA_UN, packs: 24, totalCostCents: 4800, expiryDate }),
          ),
        },
        ANA,
        NOW,
      );
      // 30 vendidas sem estoque: as 24 de janeiro e 6 das de fevereiro.
      expect(
        productLedger(db, productId).lots.map((lot) => [lot.expiryDate, lot.qtyMilli]),
        order.join(' depois '),
      ).toEqual([['2027-02-10', un(18)]]);
      expect(productLedger(db, productId).lotless).toEqual({ qtyMilli: 0, costCents: 0 });
    }
  });
});

describe('cadastro que mudou com a entrada aberta', () => {
  it('fardo de outro tamanho e validade nova são recusados, com a linha e o que mudou', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    const seen = line(productId, { packFactorMilli: 12_000 });
    createEntry(db, { note: null, lines: [seen] }, ANA, NOW);
    db.prepare('UPDATE product_codes SET factor_milli = 6000 WHERE code = ?').run(COCA_FARDO);
    expect(() => createEntry(db, { note: null, lines: [seen, seen] }, ANA, NOW)).toThrow(
      expect.objectContaining({
        code: 'ENTRY_PACK_CHANGED',
        message:
          'Linha 1 (Coca-Cola Lata 350ml): a embalagem agora tem 6 unidades, e não 12. ' +
          'Confira a quantidade e o custo.',
        details: { line: 0, packFactorMilli: 6000 },
      }),
    );
    const now = { ...seen, packFactorMilli: 6000 };
    db.prepare('UPDATE products SET tracks_expiry = 0 WHERE id = ?').run(productId);
    expect(() =>
      createEntry(db, { note: null, lines: [{ ...now, expiryDate: null }, now] }, ANA, NOW),
    ).toThrow(
      expect.objectContaining({
        code: 'ENTRY_EXPIRY_NOT_TRACKED',
        details: { line: 1, tracksExpiry: false },
      }),
    );
    expect(balance(db, productId)).toBe(24);
  });
});

describe('baixa por validade', () => {
  it('a mesma validade que chegou em dois dias é uma só: sai da entrada mais antiga primeiro', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    for (const [packs, totalCostCents] of [
      [22, 4400],
      [12, 3600],
    ] as const) {
      const lines = [line(productId, { packCode: null, packs, totalCostCents })];
      createEntry(db, { note: null, lines }, ANA, NOW);
    }
    const remove = (units: number) =>
      removeStock(
        db,
        {
          productId,
          reason: 'breakage',
          qtyMilli: un(units),
          expiryDate: '2027-03-31',
          note: null,
        },
        ANA,
        NOW,
      );
    expect(() => remove(35)).toThrow(/Dessa validade só há 34 em estoque/);
    expect(remove(30)).toMatchObject({ changeMilli: -un(30), balanceMilli: un(4) });
    // As 22 de R$ 2,00 e 8 das de R$ 3,00.
    expect(productLedger(db, productId).lots).toMatchObject([{ qtyMilli: un(4), costCents: 1200 }]);
  });
});

describe('vendido sem estoque com lote vencido na prateleira', () => {
  /** 5 na prateleira com a validade passada, e 3 vendidas: a venda pula o vencido. */
  function expiredAndSold(db: Database): number {
    const productId = coca(db);
    createEntry(
      db,
      {
        note: null,
        lines: [
          line(productId, {
            packCode: null,
            packs: 5,
            totalCostCents: 1500,
            expiryDate: '2026-12-21',
          }),
        ],
      },
      ANA,
      NOW,
    );
    saleWithoutStock(db, productId, 3, 900);
    return productId;
  }
  const FRIDAY = new Date('2026-12-25T15:00:00.000Z');

  it('a baixa não deixa o estoque negativo: diz o que fazer', () => {
    const { db } = freshAppDatabase();
    const productId = expiredAndSold(db);
    const remove = (units: number, expiryDate?: string) =>
      removeStock(
        db,
        { productId, reason: 'expiry', qtyMilli: un(units), expiryDate, note: null },
        ANA,
        FRIDAY,
      );
    for (const expiryDate of ['2026-12-21', undefined]) {
      expect(() => remove(5, expiryDate)).toThrow(
        expect.objectContaining({
          code: 'ADJUSTMENT_SOLD_WITHOUT_STOCK',
          message:
            'Só dá para baixar 2: 3 foram vendidas sem estoque. Se saíram destas, use Corrigir ' +
            'quantidade e digite o que sobrou. Se eram de uma entrega que falta lançar, lance a ' +
            'mercadoria em Entrada primeiro.',
        }),
      );
    }
    expect(balance(db, productId)).toBe(2);
    expect(remove(2, '2026-12-21').balanceMilli).toBe(0);
    expect(() => remove(1)).toThrow(/^Não há o que baixar: 3 foram vendidas/);
  });

  it('a contagem pede a validade só do que sobra, na conta que a tela faz', () => {
    for (let counted = 0; counted <= 12; counted += 1) {
      const { db } = freshAppDatabase();
      const productId = expiredAndSold(db);
      const ledger = productLedger(db, productId);
      const surplus = countSurplus(
        un(counted),
        ledger.lots.reduce((sum, lot) => sum + lot.qtyMilli, 0),
        ledger.lotless.qtyMilli,
      );
      const count = (expiryDate: string | null) =>
        countStock(
          db,
          { productId, countedQtyMilli: un(counted), expiryDate, note: null },
          ANA,
          FRIDAY,
        );
      expect(surplus).toBe(un(counted - 2)); // 5 vencidas − 3 vendidas = 2
      if (surplus > 0) {
        expect(() => count(null)).toThrow(/Digite a validade do que há a mais/);
        count('2027-06-30');
        expect(productLedger(db, productId).lots.at(-1)).toMatchObject({
          expiryDate: '2027-06-30',
          qtyMilli: surplus,
        });
      } else {
        count(null);
      }
      expect(balance(db, productId)).toBe(counted);
    }
  });
});

describe('contagem com o estoque mexendo', () => {
  it('uma venda no meio da contagem não é apagada; o reenvio não conta de novo', () => {
    const { db } = freshAppDatabase();
    const productId = coca(db);
    createEntry(
      db,
      { note: null, lines: [line(productId, { packCode: null, packs: 10 })] },
      ANA,
      NOW,
    );
    saleWithoutStock(db, productId, 3, 900); // vendidas em outro aparelho
    const input = {
      clientId: 'contagem-0001',
      productId,
      countedQtyMilli: un(10),
      expectedBalanceMilli: un(10),
      expiryDate: null,
      note: null,
    };
    expect(() => countStock(db, input, ANA, NOW)).toThrow(
      expect.objectContaining({
        code: 'COUNT_BALANCE_CHANGED',
        status: 409,
        details: { balanceMilli: un(7) },
        message:
          'O estoque mudou enquanto você contava: o sistema tinha 10 e agora tem 7. ' +
          'Confira a prateleira e corrija de novo.',
      }),
    );
    expect(balance(db, productId)).toBe(7);

    const again = { ...input, countedQtyMilli: un(6), expectedBalanceMilli: un(7) };
    const first = countStock(db, again, ANA, NOW);
    expect(first).toMatchObject({ changeMilli: -un(1), balanceMilli: un(6) });
    // A resposta se perdeu e o pedido volta, com outra venda no meio: não conta de novo.
    saleWithoutStock(db, productId, 1, 300);
    expect(countStock(db, again, ANA, LATER)).toEqual({ ...first, balanceMilli: un(5) });
    expect(balance(db, productId)).toBe(5);
    expect(() => countStock(db, { ...again, countedQtyMilli: un(8) }, ANA, LATER)).toThrow(
      expect.objectContaining({ code: 'ADJUSTMENT_REQUEST_REUSED' }),
    );
  });
});
