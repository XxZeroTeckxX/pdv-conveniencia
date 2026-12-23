// Cenário de dois dias para os relatórios: os valores esperados nos testes foram
// calculados à mão a partir dele.
import type { Actor } from '../../src/audit/audit.ts';
import { closeCash, openCash } from '../../src/cash/sessions.ts';
import type { Database } from '../../src/db/connection.ts';
import { createProduct } from '../../src/products/products.ts';
import { createCombo } from '../../src/promotions/promotions.ts';
import { cancelSale, returnItems } from '../../src/sales/returns.ts';
import { finalizeSale, type SaleInput } from '../../src/sales/sales.ts';
import { updateSettings } from '../../src/settings/settings.ts';
import { countStock, removeStock } from '../../src/stock/adjustments.ts';
import { createEntry } from '../../src/stock/entries.ts';

export const ANA: Actor = { userId: null, name: 'Ana' };
export const ADMIN = { userId: null, name: 'Ana', role: 'admin' as const };
// 18/12/2026 é sexta (loja até 02:00); a loja fica em UTC−3.
export const THU = new Date('2026-12-17T15:00:00.000Z');
export const FRI_18H = new Date('2026-12-18T21:00:00.000Z');
export const FRI_20H = new Date('2026-12-18T23:00:00.000Z');
export const FRI_23H = new Date('2026-12-19T02:00:00.000Z');
export const SAT_18H = new Date('2026-12-19T21:00:00.000Z');
export const SAT_20H = new Date('2026-12-19T23:00:00.000Z');
export const FRI = '2026-12-18';
export const SAT = '2026-12-19';
export const DRINKS = 3; // "Refrigerantes e sucos", da lista sugerida
export const SNACKS = 6; // "Salgadinhos"

export function product(
  db: Database,
  name: string,
  categoryId: number | null,
  priceCents: number,
  refCost: number,
  code: string,
): number {
  return createProduct(
    db,
    {
      name,
      categoryId,
      priceCents,
      refCost,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes: [{ code, factorMilli: 1000 }],
    },
    ANA,
    THU,
  ).id;
}

export function stockIn(
  db: Database,
  productId: number,
  code: string,
  units: number,
  cost: number,
  at = THU,
): void {
  createEntry(
    db,
    {
      note: null,
      lines: [{ productId, packCode: code, packs: units, totalCostCents: cost, expiryDate: null }],
    },
    ANA,
    at,
  );
}

let counter = 0;
export function sell(db: Database, input: Omit<SaleInput, 'clientId'>): number {
  counter += 1;
  return finalizeSale(
    db,
    { clientId: `venda-lucro-${String(counter).padStart(4, '0')}`, ...input },
    ANA,
    FRI_20H,
  ).sale.id;
}

/**
 * Sexta: 4 vendas (uma com combo no débito com taxa de 2%, uma de gelo sem estoque, uma
 * com Pix e dinheiro) e uma lata quebrada. Sábado: devolução que volta ao estoque,
 * devolução que não volta, cancelamento da venda mista, entrada do gelo (custo real maior
 * que o de referência) e a contagem (falta de salgadinho, sobra de lata).
 */
export function twoDays(db: Database): { coca: number; salg: number; gelo: number } {
  const coca = product(db, 'Coca-Cola Lata 350ml', DRINKS, 600, 30_000, 'COCA');
  const salg = product(db, 'Salgadinho de Milho', SNACKS, 900, 40_000, 'SALG');
  const gelo = product(db, 'Gelo 5kg', null, 1200, 50_000, 'GELO');
  stockIn(db, coca, 'COCA', 24, 7200); // R$ 3,00 a lata
  stockIn(db, salg, 'SALG', 10, 4000); // R$ 4,00
  // A primeira contagem confere: a de sábado já é sobra de verdade.
  countStock(
    db,
    { productId: coca, countedQtyMilli: 24_000, expiryDate: null, note: null },
    ANA,
    THU,
  );
  createCombo(
    db,
    {
      name: 'Coca + salgadinho',
      priceCents: 1800,
      groups: [
        { qtyMilli: 2000, productIds: [coca] },
        { qtyMilli: 1000, productIds: [salg] },
      ],
    },
    ANA,
    THU,
  );
  updateSettings(db, { paymentFeesBps: { cash: 0, pix: 0, debit: 200, credit: 300 } }, ADMIN, THU);

  openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
  // A: 2 latas + salgadinho no combo (R$ 21,00 por R$ 18,00), débito com 2% = R$ 0,36.
  const comboSale = sell(db, {
    lines: [
      { productId: coca, code: 'COCA', packs: 2, unitPriceCents: 600 },
      { productId: salg, code: 'SALG', packs: 1, unitPriceCents: 900 },
    ],
    payments: [{ method: 'debit', amountCents: 1800 }],
  });
  // B: 3 latas em dinheiro.
  const cashSale = sell(db, {
    lines: [{ productId: coca, code: 'COCA', packs: 3, unitPriceCents: 600 }],
    payments: [{ method: 'cash', amountCents: 1800 }],
  });
  // C: gelo sem estoque lançado (custo de referência R$ 5,00), no Pix.
  sell(db, {
    lines: [{ productId: gelo, code: 'GELO', packs: 1, unitPriceCents: 1200 }],
    payments: [{ method: 'pix', amountCents: 1200 }],
  });
  // D: 2 latas, R$ 5,00 no Pix e R$ 7,00 em dinheiro.
  const mixedSale = sell(db, {
    lines: [{ productId: coca, code: 'COCA', packs: 2, unitPriceCents: 600 }],
    payments: [
      { method: 'pix', amountCents: 500 },
      { method: 'cash', amountCents: 700 },
    ],
  });
  removeStock(
    db,
    { productId: coca, reason: 'breakage', qtyMilli: 1000, note: null },
    ANA,
    FRI_20H,
  );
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

  openCash(db, { openingFloatCents: 10_000 }, ANA, SAT_18H);
  returnItems(
    db,
    cashSale,
    {
      reason: 'customer_gave_up',
      note: null,
      restock: true,
      refunds: [{ method: 'cash', amountCents: 600 }],
      lines: [{ lineNo: 1, qtyMilli: 1000 }],
    },
    ANA,
    SAT_20H,
  );
  returnItems(
    db,
    comboSale,
    {
      reason: 'defective',
      note: null,
      restock: false,
      refunds: [{ method: 'debit', amountCents: 771 }],
      lines: [{ lineNo: 2, qtyMilli: 1000 }],
    },
    ANA,
    SAT_20H,
  );
  cancelSale(
    db,
    mixedSale,
    {
      reason: 'customer_gave_up',
      note: null,
      restock: true,
      refunds: [
        { method: 'pix', amountCents: 500 },
        { method: 'cash', amountCents: 700 },
      ],
    },
    ANA,
    SAT_20H,
  );
  stockIn(db, gelo, 'GELO', 5, 3000, SAT_20H); // R$ 6,00 cada: o gelo vendido custou R$ 1,00 a mais
  countStock(
    db,
    { productId: salg, countedQtyMilli: 8000, expiryDate: null, note: null },
    ANA,
    SAT_20H,
  );
  countStock(
    db,
    { productId: coca, countedQtyMilli: 20_000, expiryDate: null, note: null },
    ANA,
    SAT_20H,
  );
  return { coca, salg, gelo };
}
