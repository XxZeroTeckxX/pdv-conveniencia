// Lista de estoque, alertas, lotes e histórico.
import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/audit/audit.ts';
import type { Database } from '../src/db/connection.ts';
import { createProduct, type ProductInput } from '../src/products/products.ts';
import { expiryReport } from '../src/reports/stock-report.ts';
import { updateSettings } from '../src/settings/settings.ts';
import { countStock, removeStock } from '../src/stock/adjustments.ts';
import { createEntry } from '../src/stock/entries.ts';
import { insertMovement } from '../src/stock/ledger.ts';
import {
  productMovements,
  productStock,
  stockAlertCounts,
  stockList,
} from '../src/stock/overview.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const ANA: Actor = { userId: null, name: 'Ana' };
const NOW = new Date('2026-12-20T15:00:00.000Z'); // 20/12/2026 na loja
const un = (units: number): number => units * 1000;

function product(
  db: Database,
  name: string,
  code: string,
  extra: Partial<ProductInput> = {},
): number {
  return createProduct(
    db,
    {
      name,
      categoryId: null,
      priceCents: 500,
      refCost: 30_000,
      minStockMilli: 0,
      tracksExpiry: true,
      expiryAlertDays: null,
      codes: [{ code, factorMilli: 1000 }],
      ...extra,
    },
    ANA,
    NOW,
  ).id;
}

function receive(db: Database, productId: number, units: number, expiryDate: string | null): void {
  createEntry(
    db,
    {
      note: null,
      lines: [{ productId, packCode: null, packs: units, totalCostCents: units * 300, expiryDate }],
    },
    ANA,
    NOW,
  );
}

/** Loja de exemplo com um caso de cada alerta. */
interface Store {
  leite: number;
  iogurte: number;
  pao: number;
  queijo: number;
  agua: number;
  gelo: number;
  parado: number;
}

function store(db: Database): Store {
  const leite = product(db, 'Leite 1L', 'LEITE', { minStockMilli: un(8) });
  receive(db, leite, 4, '2026-12-25'); // vencendo (7 dias, padrão)
  receive(db, leite, 2, '2027-03-01');
  const iogurte = product(db, 'Iogurte', 'IOG', { expiryAlertDays: 2 });
  receive(db, iogurte, 3, '2026-12-24'); // fora do alerta de 2 dias em 20/12, dentro em 22/12
  receive(db, iogurte, 5, '2026-12-21'); // vence amanhã: dentro
  const pao = product(db, 'Pão', 'PAO');
  receive(db, pao, 10, '2026-12-20'); // vence hoje: vale hoje, vencendo
  const queijo = product(db, 'Queijo', 'QUEIJO');
  receive(db, queijo, 2, '2026-12-21');
  const agua = product(db, 'Água', 'AGUA', { tracksExpiry: false, minStockMilli: un(12) });
  receive(db, agua, 24, null);
  const gelo = product(db, 'Gelo', 'GELO', { tracksExpiry: false });
  insertMovement(
    db,
    { productId: gelo, lotId: null, type: 'sale', qtyMilli: -un(3), costCents: -900 },
    ANA,
    NOW.toISOString(),
  );
  const parado = product(db, 'Fora de linha', 'PARADO', {
    tracksExpiry: false,
    minStockMilli: un(5),
    active: false,
  });
  return { leite, iogurte, pao, queijo, agua, gelo, parado };
}

const LATER = new Date('2026-12-22T15:00:00.000Z'); // 22/12: o queijo e o iogurte de 21/12 venceram

describe('lista de estoque e alertas', () => {
  it('saldo, validade mais próxima e alertas de cada produto', () => {
    const { db } = freshAppDatabase();
    const ids = store(db);
    const items = new Map(
      stockList(db, { status: 'all', limit: 200 }, LATER).items.map((item) => [
        item.productId,
        item,
      ]),
    );
    expect(items.get(ids.leite)).toMatchObject({
      balanceMilli: un(6),
      expiringMilli: un(4),
      nextExpiry: '2026-12-25',
      alerts: ['expiring', 'below_min'],
    });
    expect(items.get(ids.iogurte)).toMatchObject({
      expiredMilli: un(5),
      expiringMilli: un(3),
      alerts: ['expired', 'expiring'],
    });
    expect(items.get(ids.pao)).toMatchObject({ expiredMilli: un(10), alerts: ['expired'] });
    expect(items.get(ids.agua)).toMatchObject({ balanceMilli: un(24), alerts: [] });
    expect(items.get(ids.gelo)).toMatchObject({
      balanceMilli: -un(3),
      pendingMilli: -un(3),
      alerts: ['negative'],
    });
    // Produto desativado não entra no "abaixo do mínimo".
    expect(items.get(ids.parado)).toMatchObject({ balanceMilli: 0, alerts: [] });
  });

  it('o que vence hoje é "vencendo", não vencido; prazo próprio do produto vale', () => {
    const { db } = freshAppDatabase();
    const ids = store(db);
    const items = new Map(
      stockList(db, { limit: 200 }, NOW).items.map((item) => [item.productId, item]),
    );
    expect(items.get(ids.pao)?.alerts).toEqual(['expiring']);
    // Iogurte: alerta de 2 dias; só o lote de 21/12 está dentro.
    expect(items.get(ids.iogurte)).toMatchObject({ expiringMilli: un(5), expiredMilli: 0 });
  });

  it('o prazo padrão vem das configurações', () => {
    const { db } = freshAppDatabase();
    const ids = store(db);
    updateSettings(db, { expiryAlertDays: 3 }, { ...ANA, role: 'admin' }, NOW);
    const leite = stockList(db, { q: 'leite' }, NOW).items[0];
    expect(leite?.productId).toBe(ids.leite);
    // Com 3 dias, o lote de 25/12 sai do alerta de vencimento (fica só o mínimo).
    expect(leite?.alerts).toEqual(['below_min']);
  });

  it('filtra por alerta e conta os alertas para o Início', () => {
    const { db } = freshAppDatabase();
    const ids = store(db);
    removeStock(
      db,
      { productId: ids.agua, reason: 'loss', qtyMilli: un(20), note: null },
      ANA,
      LATER,
    );
    const names = (alert: 'expired' | 'expiring' | 'below_min' | 'negative'): string[] =>
      stockList(db, { alert }, LATER).items.map((item) => item.name);
    // Vencidos e vencendo: o que vence antes primeiro; no empate, por nome.
    expect(names('expired')).toEqual(['Pão', 'Iogurte', 'Queijo']);
    expect(names('expiring')).toEqual(['Iogurte', 'Leite 1L']);
    expect(names('below_min')).toEqual(['Água', 'Leite 1L']);
    expect(names('negative')).toEqual(['Gelo']);
    expect(stockAlertCounts(db, LATER)).toEqual({
      expired: 3,
      expiring: 2,
      below_min: 2,
      negative: 1,
    });
    // Busca e alerta juntos; página.
    expect(
      stockList(db, { alert: 'expired', q: 'queijo' }, LATER).items.map((item) => item.name),
    ).toEqual(['Queijo']);
    expect(stockList(db, { alert: 'expired', limit: 1, offset: 1 }, LATER)).toMatchObject({
      total: 3,
      items: [{ name: 'Iogurte' }],
    });
  });

  it('preço, custo e lucro de cada produto, e a ordem do menor lucro', () => {
    const { db } = freshAppDatabase();
    // Custo em centésimos de centavo: 40_000 = R$ 4,00.
    product(db, 'Abaixo do custo', 'A1', { priceCents: 300, refCost: 40_000 });
    product(db, 'Bom lucro', 'B1', { priceCents: 1000, refCost: 40_000 });
    product(db, 'Lucro menor', 'C1', { priceCents: 500, refCost: 40_000 });
    product(db, 'Custo não informado', 'D1', { priceCents: 500, refCost: 0 });
    const list = (query: Parameters<typeof stockList>[1]): [string, number | null][] =>
      stockList(db, query, NOW).items.map((item) => [item.name, item.marginBps]);
    expect(list({ sort: 'margin' })).toEqual([
      ['Abaixo do custo', -3333],
      ['Lucro menor', 2000],
      ['Bom lucro', 6000],
      ['Custo não informado', null],
    ]);
    expect(stockList(db, { sort: 'margin', limit: 1, offset: 1 }, NOW)).toMatchObject({
      total: 4,
      items: [{ name: 'Lucro menor', priceCents: 500, refCost: 40_000 }],
    });
    // Sem pedir, por nome.
    expect(list({}).map(([name]) => name)).toEqual([
      'Abaixo do custo',
      'Bom lucro',
      'Custo não informado',
      'Lucro menor',
    ]);
  });

  it('desativado que ainda tem saldo aparece na lista, como nos alertas', () => {
    const { db } = freshAppDatabase();
    // Saiu de linha com um lote na prateleira, que venceu: o Início conta "Vencidos (1)".
    const biscoito = product(db, 'Biscoito Antigo', 'BISC');
    receive(db, biscoito, 3, '2026-12-21');
    db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(biscoito);
    // Saiu de linha sem nada no estoque: não precisa aparecer.
    product(db, 'Chiclete Antigo', 'CHIC', { active: false });
    product(db, 'Bala', 'BALA');
    expect(stockAlertCounts(db, LATER).expired).toBe(1);
    const names = (query: Parameters<typeof stockList>[1]): string[] =>
      stockList(db, query, LATER).items.map((item) => item.name);
    expect(names({ alert: 'expired' })).toEqual(['Biscoito Antigo']);
    expect(names({})).toEqual(['Bala', 'Biscoito Antigo']);
    expect(names({ q: 'BISC' })).toEqual(['Biscoito Antigo']);
    expect(stockList(db, {}, LATER).total).toBe(2);
    // Pedido explícito continua valendo (tela Produtos e filtros).
    expect(names({ status: 'active' })).toEqual(['Bala']);
    expect(names({ status: 'inactive' })).toEqual(['Biscoito Antigo', 'Chiclete Antigo']);
  });
});

describe('estoque de um produto', () => {
  it('lotes com saldo na ordem em que saem: vencidos primeiro, depois FEFO', () => {
    const { db } = freshAppDatabase();
    const ids = store(db);
    receive(db, ids.iogurte, 1, '2027-01-10');
    const stock = productStock(db, ids.iogurte, LATER);
    expect(stock).toMatchObject({ balanceMilli: un(9), pendingMilli: 0, alertDays: 2 });
    expect(stock.lots.map((lot) => [lot.expiryDate, lot.status, lot.qtyMilli / 1000])).toEqual([
      ['2026-12-21', 'expired', 5],
      ['2026-12-24', 'expiring', 3],
      ['2027-01-10', 'ok', 1],
    ]);
    expect(productStock(db, ids.gelo, LATER)).toMatchObject({
      balanceMilli: -un(3),
      pendingMilli: -un(3),
      pendingCostCents: -900,
      lots: [],
    });
    expect(() => productStock(db, 999, NOW)).toThrow(
      expect.objectContaining({ code: 'PRODUCT_NOT_FOUND' }),
    );
  });

  it('histórico de movimentações com motivo e observação, mais nova primeiro', () => {
    const { db } = freshAppDatabase();
    const ids = store(db);
    removeStock(
      db,
      {
        productId: ids.agua,
        reason: 'breakage',
        qtyMilli: un(2),
        note: 'fardo rasgado',
      },
      ANA,
      NOW,
    );
    countStock(
      db,
      { productId: ids.agua, countedQtyMilli: un(21), expiryDate: null, note: null },
      ANA,
      NOW,
    );
    const movements = productMovements(db, ids.agua);
    expect(movements.map((m) => [m.type, m.reason, m.qtyMilli / 1000, m.note])).toEqual([
      ['adjustment', 'inventory', -1, null],
      ['adjustment', 'breakage', -2, 'fardo rasgado'],
      ['entry', null, 24, null],
    ]);
    const firstPage = productMovements(db, ids.agua, { limit: 2 });
    expect(
      productMovements(db, ids.agua, { beforeId: firstPage[1]?.id }).map((m) => m.type),
    ).toEqual(['entry']);
  });
});

describe('produto que deixou de controlar validade', () => {
  it('não aparece mais como vencido, nem na lista, nem nos avisos, nem no relatório', () => {
    const { db } = freshAppDatabase();
    const leite = product(db, 'Leite 1L', 'LEITE');
    receive(db, leite, 4, '2026-12-21');
    const later = new Date('2026-12-25T15:00:00.000Z');
    const seen = () => ({
      alerts: stockAlertCounts(db, later).expired,
      list: stockList(db, {}, later).items.map((item) => [item.expiredMilli, item.nextExpiry]),
      lots: productStock(db, leite, later).lots.map((lot) => [lot.status, lot.expiryDate]),
      report: expiryReport(db, later, 7).lots.length,
    });
    expect(seen()).toEqual({
      alerts: 1,
      list: [[4000, '2026-12-21']],
      lots: [['expired', '2026-12-21']],
      report: 1,
    });
    db.prepare('UPDATE products SET tracks_expiry = 0 WHERE id = ?').run(leite);
    expect(seen()).toEqual({ alerts: 0, list: [[0, null]], lots: [[null, null]], report: 0 });
  });
});
