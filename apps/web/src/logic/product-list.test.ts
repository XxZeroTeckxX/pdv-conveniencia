import { describe, expect, it } from 'vitest';
import type { LotView, StockItem } from '../api/types.ts';
import {
  expiryNote,
  expiryWhen,
  groupByExpiry,
  percentText,
  profitPercent,
  productListParams,
  readProductView,
  soldWithoutStock,
} from './product-list.ts';

const TODAY = '2026-12-21';

function item(changes: Partial<StockItem> = {}): StockItem {
  return {
    productId: 1,
    name: 'Iogurte',
    categoryName: null,
    priceCents: 450,
    refCost: 28_000,
    marginBps: 3778,
    active: true,
    tracksExpiry: true,
    minStockMilli: 0,
    balanceMilli: 8000,
    pendingMilli: 0,
    expiredMilli: 0,
    expiringMilli: 0,
    nextExpiry: '2027-03-15',
    alerts: [],
    ...changes,
  };
}

describe('filtros da lista de produtos', () => {
  const asked = (...args: Parameters<typeof productListParams>): string =>
    productListParams(...args).toString();

  it('o endereço diz o que ver; valor desconhecido mostra todos', () => {
    expect(readProductView('expired')).toBe('expired');
    expect(readProductView('menor-lucro')).toBe('menor-lucro');
    expect(readProductView('qualquer')).toBe('todos');
    expect(readProductView(null)).toBe('todos');
  });

  it('cada filtro vira o pedido ao servidor', () => {
    expect(asked('todos', '', '')).toBe('');
    expect(asked('expiring', '', '')).toBe('alert=expiring');
    expect(asked('menor-lucro', '', '3')).toBe('sort=margin&status=active&categoryId=3');
    expect(asked('fora-de-linha', ' coca ', '')).toBe('status=inactive&q=coca');
  });

  it('buscando em "Todos", o fora de linha também aparece', () => {
    expect(asked('todos', 'coca', '')).toBe('status=all&q=coca');
    // Nos avisos, o servidor já traz o fora de linha que ainda tem estoque.
    expect(asked('expired', 'coca', '')).toBe('alert=expired&q=coca');
  });
});

describe('lucro, validade e venda sem estoque em palavras', () => {
  it('lucro em porcentagem inteira', () => {
    expect(percentText(545, 1000)).toBe('55%');
    expect(percentText(0, 1000)).toBe('0%');
    expect(percentText(-1000, 3000)).toBe('−33%');
    expect(percentText(1000, 0)).toBe('');
    expect(profitPercent(700, 32_167)).toBe('54%');
    expect(profitPercent(300, 40_000)).toBe('−33%');
  });

  it('arredonda uma vez só: 37,497% é 37%, e não 38%', () => {
    expect(percentText(3386, 9030)).toBe('37%');
    // Preço de R$ 100,00 e custo de R$ 62,503.
    expect(profitPercent(10_000, 625_030)).toBe('37%');
  });

  it('quando vence, contando os dias', () => {
    expect(expiryWhen('2026-10-12', TODAY)).toBe('Venceu em 12/10/2026');
    expect(expiryWhen('2026-12-18', TODAY)).toBe('Venceu há 3 dias');
    expect(expiryWhen('2026-12-20', TODAY)).toBe('Venceu ontem');
    expect(expiryWhen('2026-12-21', TODAY)).toBe('Vence hoje');
    expect(expiryWhen('2026-12-22', TODAY)).toBe('Vence amanhã');
    expect(expiryWhen('2027-01-02', TODAY)).toBe('Vence em 12 dias');
    expect(expiryWhen('2027-06-30', TODAY)).toBe('Vence em 30/06/2027');
  });

  it('a validade mais próxima, e quanto do estoque quando não é tudo', () => {
    expect(expiryNote(item(), TODAY)).toEqual({ text: '15/03/2027', detail: null, tone: null });
    expect(expiryNote(item({ nextExpiry: '2026-12-26', expiringMilli: 8000 }), TODAY)).toEqual({
      text: 'Vence em 5 dias',
      detail: null,
      tone: 'orange',
    });
    expect(expiryNote(item({ nextExpiry: '2026-12-26', expiringMilli: 2000 }), TODAY)).toEqual({
      text: 'Vence em 5 dias',
      detail: '2 vencendo',
      tone: 'orange',
    });
    expect(
      expiryNote(
        item({ nextExpiry: '2026-12-20', expiredMilli: 1000, expiringMilli: 3000 }),
        TODAY,
      ),
    ).toEqual({ text: 'Venceu ontem', detail: '1 vencido · 3 vencendo', tone: 'red' });
  });

  it('sem estoque com validade, ou produto sem validade', () => {
    expect(expiryNote(item({ nextExpiry: null, balanceMilli: 0 }), TODAY).text).toBe('—');
    expect(expiryNote(item({ nextExpiry: null, tracksExpiry: false }), TODAY).text).toBe(
      'Sem validade',
    );
  });

  it('a mesma validade é uma linha só; o vencido fica separado', () => {
    const lot = (lotId: number, expiryDate: string | null, qtyMilli: number): LotView => ({
      lotId,
      expiryDate,
      status: expiryDate === null ? null : expiryDate < TODAY ? 'expired' : 'ok',
      initialQtyMilli: qtyMilli,
      qtyMilli,
      costCents: 100,
      createdAt: '2026-12-20T12:00:00.000Z',
      entryId: 1,
      adjustmentId: null,
      packCode: null,
    });
    const lots = [
      lot(1, '2026-12-20', 1000),
      lot(2, '2026-12-20', 2000),
      lot(3, '2027-06-30', 21_000),
      lot(4, '2027-06-30', 2000),
      lot(5, null, 3000),
      lot(6, null, 1000),
    ];
    expect(groupByExpiry(lots).map((item) => [item.expiryDate, item.qtyMilli])).toEqual([
      ['2026-12-20', 3000],
      ['2027-06-30', 23_000],
      [null, 4000],
    ]);
  });

  it('vendido sem estoque', () => {
    expect(soldWithoutStock(-1000)).toBe('1 vendido sem estoque');
    expect(soldWithoutStock(-3000)).toBe('3 vendidos sem estoque');
    expect(soldWithoutStock(0)).toBeNull();
  });
});
