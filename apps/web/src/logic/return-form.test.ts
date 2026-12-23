import { describe, expect, it } from 'vitest';
import type { Sale, SaleItem, SaleReturn } from '../api/types.ts';
import {
  attemptNotice,
  cancelValue,
  canReturn,
  chosenMethod,
  chosenUnits,
  parseRefundFields,
  parseUnits,
  refundFields,
  refundsForTotal,
  remainingOf,
  restockText,
  returnDoneText,
  returnedItems,
  returnValue,
  salesDefaultDate,
  suggestedRefunds,
  unitsProblem,
} from './return-form.ts';

function item(overrides: Partial<SaleItem>): SaleItem {
  return {
    lineNo: 1,
    productId: 1,
    code: null,
    factorMilli: 1000,
    packs: 1,
    qtyMilli: 1000,
    description: 'Produto',
    unitPriceCents: 600,
    grossCents: 600,
    discountCents: 0,
    netCents: 600,
    costCents: 200,
    returnedQtyMilli: 0,
    refundedCents: 0,
    returnedCostCents: 0,
    ...overrides,
  };
}

function sale(overrides: Partial<Sale> = {}): Sale {
  return {
    id: 1,
    clientId: 'venda-0001',
    cashSessionId: 1,
    businessDate: '2026-12-18',
    status: 'completed',
    at: '2026-12-18T23:00:00.000Z',
    actor: 'Ana',
    grossCents: 7700,
    discountCents: 0,
    totalCents: 7700,
    costCents: 2900,
    changeCents: 0,
    promotions: [],
    items: [
      item({
        lineNo: 1,
        packs: 2,
        qtyMilli: 2000,
        grossCents: 1200,
        netCents: 1200,
        costCents: 400,
      }),
      item({
        lineNo: 2,
        factorMilli: 12_000,
        qtyMilli: 12_000,
        unitPriceCents: 6500,
        grossCents: 6500,
        netCents: 6500,
        costCents: 2500,
      }),
    ],
    payments: [
      {
        method: 'pix',
        amountCents: 2000,
        tenderedCents: 2000,
        changeCents: 0,
        feeBps: 0,
        feeCents: 0,
      },
      {
        method: 'cash',
        amountCents: 5700,
        tenderedCents: 6000,
        changeCents: 300,
        feeBps: 0,
        feeCents: 0,
      },
    ],
    cancelledAt: null,
    cancelledBy: null,
    refundedCents: 0,
    returns: [],
    ...overrides,
  };
}

describe('formulário de devolução', () => {
  it('valor que volta por unidade, igual ao do servidor; o fardo devolve em parte', () => {
    const value = returnValue(
      sale(),
      new Map([
        [1, 1000],
        [2, 5000],
      ]),
    );
    expect(value).toEqual({
      lines: [
        { lineNo: 1, qtyMilli: 1000, refundCents: 600 },
        { lineNo: 2, qtyMilli: 5000, refundCents: 2708 },
      ],
      totalCents: 3308,
    });
    expect(cancelValue(sale())).toBe(7700);
  });

  it('o que resta depois de devoluções; venda sem nada a devolver', () => {
    const partial = sale({
      items: [
        item({
          qtyMilli: 2000,
          netCents: 1200,
          returnedQtyMilli: 1000,
          refundedCents: 600,
          returnedCostCents: 100,
        }),
      ],
    });
    expect(remainingOf(partial.items[0] as SaleItem)).toEqual({
      qtyMilli: 1000,
      netCents: 600,
    });
    expect(canReturn(partial)).toBe(true);
    expect(cancelValue(partial)).toBe(600);
    const done = sale({ items: [item({ returnedQtyMilli: 1000, refundedCents: 600 })] });
    expect(canReturn(done)).toBe(false);
    expect(canReturn(sale({ status: 'cancelled' }))).toBe(false);
  });

  it('unidades digitadas: vazio é zero; até o que resta; só inteiros', () => {
    expect(parseUnits('', 12_000)).toBe(0);
    expect(parseUnits('6', 12_000)).toBe(6000);
    expect(parseUnits('13', 12_000)).toBeNull();
    expect(parseUnits('1,5', 12_000)).toBeNull();
  });

  it('reembolso sugerido e conferido', () => {
    const cancel = suggestedRefunds(sale(), 'cancellation', 7700);
    expect(cancel).toEqual([
      { method: 'pix', amountCents: 2000 },
      { method: 'cash', amountCents: 5700 },
    ]);
    const fields = refundFields(cancel);
    expect(fields).toEqual({ cash: '57,00', pix: '20,00', debit: '', credit: '' });
    expect(parseRefundFields(fields, 7700)).toEqual({
      ok: true,
      refunds: [
        { method: 'cash', amountCents: 5700 },
        { method: 'pix', amountCents: 2000 },
      ],
    });
    expect(parseRefundFields({ ...fields, cash: '50' }, 7700)).toMatchObject({ ok: false });
    expect(parseRefundFields({ ...fields, cash: 'cinquenta' }, 7700)).toMatchObject({ ok: false });
    expect(suggestedRefunds(sale(), 'return', 600)).toEqual([{ method: 'cash', amountCents: 600 }]);
  });
});

function back(overrides: Partial<SaleReturn>): SaleReturn {
  return {
    id: 1,
    clientId: 'devolucao-0001',
    kind: 'return',
    reason: 'customer_gave_up',
    note: null,
    restock: true,
    cashSessionId: 1,
    businessDate: '2026-12-18',
    refundCents: 600,
    actor: 'Ana',
    at: '2026-12-18T23:10:00.000Z',
    refunds: [{ method: 'cash', amountCents: 600 }],
    items: [{ lineNo: 1, qtyMilli: 1000, restockedQtyMilli: 1000, refundCents: 600 }],
    ...overrides,
  };
}

/** `formatBRL` separa o "R$" do valor com um espaço que não quebra a linha. */
const plain = (text: string): string => text.replaceAll('\u00a0', ' ');

describe('o que a página diz da devolução', () => {
  it('resposta perdida: diz se o pedido entrou, em vez de deixar refazer', () => {
    const attempt = { clientId: 'devolucao-0001', refusal: null };
    expect(attemptNotice(sale(), attempt)).toEqual({
      ok: false,
      text: 'Nada foi gravado. Se precisar, faça de novo.',
    });
    const recorded = attemptNotice(sale({ returns: [back({})] }), attempt);
    expect(recorded.ok).toBe(true);
    expect(plain(recorded.text)).toBe('Devolução feita. Devolva ao cliente R$ 6,00 em dinheiro.');
    // Mudou a quantidade e reenviou: vale o primeiro, e a pessoa precisa saber.
    const changed = attemptNotice(sale({ returns: [back({})] }), {
      clientId: 'devolucao-0001',
      refusal: 'Este pedido já foi registrado com outro conteúdo.',
    });
    expect(plain(changed.text)).toBe(
      'Valeu o que foi pedido primeiro. Devolução feita. Devolva ao cliente R$ 6,00 em dinheiro.',
    );
    expect(
      attemptNotice(sale(), { clientId: 'x', refusal: 'Esta venda teve outra devolução.' }),
    ).toEqual({ ok: false, text: 'Esta venda teve outra devolução.' });
  });

  it('só diz que voltou para o estoque o que voltou mesmo', () => {
    const items = (restockedQtyMilli: number) => [
      { lineNo: 1, qtyMilli: 3000, restockedQtyMilli, refundCents: 1800 },
    ];
    expect(restockText(back({ items: items(3000) }))).toBe('voltou para o estoque');
    expect(restockText(back({ items: items(0), restock: false }))).toBe(
      'não voltou para o estoque (perda)',
    );
    expect(restockText(back({ items: items(0) }))).toMatch(
      /^não voltou para o estoque \(perda\): /,
    );
    expect(restockText(back({ items: items(2000) }))).toMatch(/^1 não voltou para o estoque/);
    expect(restockText(back({ items: items(1000) }))).toMatch(/^2 não voltaram para o estoque/);
  });

  it('parte de um fardo aparece em unidades, não como fardo', () => {
    const pack = sale({
      items: [
        item({ lineNo: 1, description: 'Água' }),
        item({
          lineNo: 2,
          factorMilli: 12_000,
          qtyMilli: 12_000,
          description: 'Pilsen (Fardo 12)',
        }),
      ],
    });
    const lines = (qtyMilli: number) => [
      { lineNo: 1, qtyMilli: 1000, restockedQtyMilli: 1000, refundCents: 600 },
      { lineNo: 2, qtyMilli, restockedQtyMilli: qtyMilli, refundCents: 416 },
    ];
    expect(returnedItems(pack, back({ items: lines(1000) }))).toBe(
      '1 × Água, 1 unidade de Pilsen (Fardo 12)',
    );
    expect(returnedItems(pack, back({ items: lines(12_000) }))).toBe(
      '1 × Água, 12 unidades de Pilsen (Fardo 12)',
    );
  });

  it('diz em que forma devolver, não só o total', () => {
    const two = back({
      kind: 'cancellation',
      refunds: [
        { method: 'cash', amountCents: 574 },
        { method: 'pix', amountCents: 1505 },
      ],
    });
    expect(plain(returnDoneText(two))).toBe(
      'Venda cancelada. Devolva ao cliente R$ 5,74 em dinheiro e R$ 15,05 no Pix.',
    );
    expect(returnDoneText(back({ refunds: [] }))).toBe('Devolução feita.');
  });
});

describe('avisos da janela', () => {
  it('mudar a quantidade refaz o valor, na forma que a pessoa escolheu', () => {
    const none = refundFields([]);
    expect(chosenMethod({ ...none, pix: '10,00' })).toBe('pix');
    expect(refundsForTotal(sale(), 'return', 1200, 'pix')).toEqual({ ...none, pix: '12,00' });
    expect(refundsForTotal(sale(), 'return', 0, 'pix')).toEqual(none);
    // Tudo apagado, ou repartido à mão: volta a sugestão.
    expect(chosenMethod(none)).toBeNull();
    expect(chosenMethod({ ...none, cash: '5,00', pix: '5,00' })).toBeNull();
    expect(refundsForTotal(sale(), 'return', 1200, null)).toEqual({ ...none, cash: '12,00' });
  });

  it('sem escolha, cada forma só até o que entrou nela', () => {
    // Pix 20,00 e dinheiro 57,00.
    expect(refundsForTotal(sale(), 'return', 6000, null)).toEqual({
      ...refundFields([]),
      cash: '57,00',
      pix: '3,00',
    });
  });

  it('diz qual forma está errada e quanto falta ou sobra', () => {
    const none = refundFields([]);
    expect(parseRefundFields({ ...none, credit: '10,0,0' }, 1000)).toEqual({
      ok: false,
      error: 'Não entendi o valor "10,0,0" em Crédito. Ex.: 12,50.',
    });
    const short = parseRefundFields({ ...none, pix: '10,00' }, 1500);
    expect(short.ok || plain(short.error)).toBe(
      'Os valores somam R$ 10,00, e é preciso devolver R$ 15,00: faltam R$ 5,00.',
    );
    const over = parseRefundFields({ ...none, pix: '16,00' }, 1500);
    expect(over.ok || plain(over.error)).toContain('sobram R$ 1,00');
  });

  it('quantidade errada: diz o produto e o que vale', () => {
    const line = item({ description: 'Guaraná', qtyMilli: 3000 });
    expect(unitsProblem(line, '3')).toBeNull();
    expect(unitsProblem(line, '')).toBeNull();
    expect(unitsProblem(line, '4')).toBe('De Guaraná, só dá para devolver 3.');
    expect(unitsProblem(line, '1,5')).toBe(
      'Não entendi "1,5" em Guaraná. Digite um número inteiro.',
    );
    expect(chosenUnits(sale(), { 1: '1', 2: '99' })).toEqual(new Map([[1, 1000]]));
  });
});

describe('data em que "Procurar venda" abre', () => {
  const open = {
    id: 1,
    businessDate: '2026-12-19',
    openedAt: '2026-12-19T21:00:00.000Z',
    openedBy: 'Loja',
    deadline: '2026-12-20T06:00:00.000Z',
    overdue: false,
  };

  it('com o caixa aberto, a data dele, mesmo se ele é de outro dia', () => {
    expect(salesDefaultDate({ open, today: '2026-12-21', canReopen: false })).toBe('2026-12-19');
  });

  it('sem caixa aberto, o dia de hoje da loja, que o servidor diz', () => {
    expect(salesDefaultDate({ open: null, today: '2026-12-19', canReopen: true })).toBe(
      '2026-12-19',
    );
  });
});
