import { describe, expect, it } from 'vitest';
import {
  addDays,
  allocateFefo,
  costAtReference,
  countSurplus,
  entryQuantity,
  expiryStatus,
  proportionalCost,
  storeDate,
  unitCostOf,
  type LotBalance,
} from './stock.ts';

const TODAY = '2026-12-20';
const un = (units: number): number => units * 1000;

function lot(
  lotId: number,
  expiryDate: string | null,
  units: number,
  costCents: number,
): LotBalance {
  return { lotId, expiryDate, qtyMilli: un(units), costCents };
}

describe('datas da loja', () => {
  it('o dia é o da loja, não o de UTC', () => {
    expect(storeDate(new Date('2026-12-20T02:59:00Z'))).toBe('2026-12-19');
    expect(storeDate(new Date('2026-12-20T03:00:00Z'))).toBe('2026-12-20');
  });

  it('soma dias atravessando mês e ano', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(() => addDays('30/12/2026', 1)).toThrow(RangeError);
  });

  it('o que vence hoje ainda vale hoje; vencendo dentro do prazo do alerta', () => {
    expect(expiryStatus('2026-12-19', TODAY, 7)).toBe('expired');
    expect(expiryStatus('2026-12-20', TODAY, 7)).toBe('expiring');
    expect(expiryStatus('2026-12-27', TODAY, 7)).toBe('expiring');
    expect(expiryStatus('2026-12-28', TODAY, 7)).toBe('ok');
    expect(expiryStatus('2026-12-20', TODAY, 0)).toBe('expiring');
    expect(expiryStatus('2026-12-21', TODAY, 0)).toBe('ok');
  });
});

describe('custo proporcional sem centavo perdido', () => {
  it('fardo de 12 por R$ 25,00 vendido de um em um soma R$ 25,00, não R$ 24,99', () => {
    let remainingCost = 2500;
    let remainingQty = un(12);
    const parts: number[] = [];
    while (remainingQty > 0) {
      const cost = proportionalCost(remainingCost, remainingQty, un(1));
      parts.push(cost);
      remainingCost -= cost;
      remainingQty -= un(1);
    }
    expect(parts.reduce((sum, value) => sum + value, 0)).toBe(2500);
    expect(new Set(parts)).toEqual(new Set([208, 209]));
    expect(remainingCost).toBe(0);
  });

  it('a soma fecha em qualquer divisão das saídas', () => {
    for (const splits of [[5, 4, 3], [1, 11], [7, 2, 2, 1], [12]]) {
      let remainingCost = 1001;
      let remainingQty = un(12);
      let total = 0;
      for (const units of splits) {
        const cost = proportionalCost(remainingCost, remainingQty, un(units));
        total += cost;
        remainingCost -= cost;
        remainingQty -= un(units);
      }
      expect(total, splits.join('+')).toBe(1001);
    }
  });

  it('recusa sair mais do que resta ou nada', () => {
    expect(() => proportionalCost(1000, un(2), un(3))).toThrow(RangeError);
    expect(() => proportionalCost(1000, un(2), 0)).toThrow(RangeError);
  });

  it('custo pela referência e custo por unidade do lote', () => {
    expect(costAtReference(20_833, un(3))).toBe(625); // 3 × R$ 2,0833 = R$ 6,2499
    expect(costAtReference(35_000, un(1))).toBe(350);
    expect(unitCostOf(2500, un(12))).toBe(20_833);
    expect(unitCostOf(7500, un(36))).toBe(20_833);
    expect(unitCostOf(0, un(5))).toBe(0);
    expect(() => unitCostOf(100, 0)).toThrow(RangeError);
  });
});

describe('FEFO', () => {
  it('sai primeiro o que vence primeiro; sem validade por último; empate pela entrada', () => {
    const lots = [
      lot(1, null, 5, 500),
      lot(2, '2027-03-01', 5, 600),
      lot(3, '2027-01-10', 5, 700),
      lot(4, '2027-01-10', 5, 800),
    ];
    const result = allocateFefo(lots, un(17), TODAY);
    expect(result.allocations.map((a) => [a.lotId, a.qtyMilli / 1000])).toEqual([
      [3, 5],
      [4, 5],
      [2, 5],
      [1, 2],
    ]);
    expect(result.allocations.map((a) => a.costCents)).toEqual([700, 800, 600, 200]);
    expect(result.shortfallMilli).toBe(0);
  });

  it('na venda, lote vencido é ignorado; o que faltar volta como falta', () => {
    const lots = [lot(1, '2026-12-19', 10, 1000), lot(2, '2026-12-20', 3, 300)];
    const result = allocateFefo(lots, un(5), TODAY, 'sale');
    expect(result.allocations).toEqual([{ lotId: 2, qtyMilli: un(3), costCents: 300 }]);
    expect(result.shortfallMilli).toBe(un(2));
  });

  it('no ajuste automático, os vencidos saem primeiro', () => {
    const lots = [
      lot(1, '2027-02-01', 4, 400),
      lot(2, '2026-12-01', 2, 200),
      lot(3, '2026-12-15', 2, 220),
    ];
    const result = allocateFefo(lots, un(5), TODAY, 'removal');
    expect(result.allocations.map((a) => [a.lotId, a.qtyMilli / 1000])).toEqual([
      [2, 2],
      [3, 2],
      [1, 1],
    ]);
  });

  it('estoque zerado: tudo é falta; lote sem saldo não entra', () => {
    expect(allocateFefo([], un(2), TODAY)).toEqual({ allocations: [], shortfallMilli: un(2) });
    expect(allocateFefo([lot(1, null, 0, 0)], un(1), TODAY).shortfallMilli).toBe(un(1));
    expect(() => allocateFefo([], 0, TODAY)).toThrow(RangeError);
  });
});

describe('linha de entrada', () => {
  it('embalagens × fator', () => {
    expect(entryQuantity(3, 12_000)).toBe(un(36));
    expect(entryQuantity(5, 1000)).toBe(un(5));
  });
});

describe('contagem: quanto sobra em relação aos lotes', () => {
  it('o vendido sem estoque sai antes dos lotes', () => {
    expect(countSurplus(3000, 5000, 0)).toBe(-2000); // faltam 2
    expect(countSurplus(7000, 5000, 0)).toBe(2000);
    // 5 vencidas na prateleira e 3 vendidas sem estoque: na loja há 2; contou 3, sobra 1.
    expect(countSurplus(3000, 5000, -3000)).toBe(1000);
    // Vendeu mais do que havia nos lotes: tudo o que foi contado é novo.
    expect(countSurplus(6000, 0, -12_000)).toBe(6000);
    expect(countSurplus(6000, 5000, -12_000)).toBe(6000);
    expect(countSurplus(0, 0, 0)).toBe(0);
  });
});
