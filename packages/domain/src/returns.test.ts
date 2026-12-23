import { describe, expect, it } from 'vitest';
import { checkRefunds, reasonProblem, refundShare, suggestRefunds } from './returns.ts';

describe('valor devolvido', () => {
  it('proporcional ao que resta da linha; a última devolução leva o resto exato', () => {
    // Fardo de 12 por R$ 65,00: devolve 5, depois 7.
    const first = refundShare({ qtyMilli: 12_000, netCents: 6500 }, 5000);
    expect(first).toBe(2708);
    const second = refundShare({ qtyMilli: 7000, netCents: 6500 - 2708 }, 7000);
    expect(second).toBe(3792);
    expect(first + second).toBe(6500);
  });

  it('não devolve mais do que resta', () => {
    const remaining = { qtyMilli: 2000, netCents: 1200 };
    expect(() => refundShare(remaining, 3000)).toThrow(/maior que a que resta/);
    expect(() => refundShare(remaining, 0)).toThrow(/maior que a que resta/);
  });
});

describe('motivo', () => {
  it('motivo da lista; "Outro" exige observação; observação até 200', () => {
    expect(reasonProblem('defective', null)).toBeNull();
    expect(reasonProblem('other', 'cliente pediu')).toBeNull();
    expect(reasonProblem('other', '   ')).toMatch(/Outro/);
    expect(reasonProblem('sei-la', null)).toMatch(/Escolha o motivo/);
    expect(reasonProblem('expired', 'x'.repeat(201))).toMatch(/200/);
  });
});

describe('reembolso sugerido e conferido', () => {
  const payments = [
    { method: 'pix' as const, amountCents: 2000 },
    { method: 'cash' as const, amountCents: 8125 },
  ];

  it('cancelamento: igual ao pagamento, forma por forma', () => {
    expect(suggestRefunds('cancellation', 10_125, payments)).toEqual(payments);
  });

  it('cancelamento depois de devolução: desconta o que já voltou em cada forma', () => {
    expect(suggestRefunds('cancellation', 7125, payments, { pix: 2000, cash: 1000 })).toEqual([
      { method: 'cash', amountCents: 7125 },
    ]);
    // Devolvido antes em Pix além do que foi pago nele: o resto sai do dinheiro.
    expect(suggestRefunds('cancellation', 6000, payments, { pix: 4125 })).toEqual([
      { method: 'cash', amountCents: 6000 },
    ]);
  });

  it('devolução de parte: tudo na forma principal da venda', () => {
    expect(suggestRefunds('return', 600, payments)).toEqual([{ method: 'cash', amountCents: 600 }]);
    expect(suggestRefunds('return', 0, payments)).toEqual([]);
  });

  it('devolução de parte: a forma principal só até o que ainda há nela', () => {
    const mixed = [
      { method: 'credit' as const, amountCents: 6000 },
      { method: 'cash' as const, amountCents: 4000 },
    ];
    // Devolução de R$ 70 numa venda de R$ 60 no crédito + R$ 40 em dinheiro.
    expect(suggestRefunds('return', 7000, mixed)).toEqual([
      { method: 'credit', amountCents: 6000 },
      { method: 'cash', amountCents: 1000 },
    ]);
    // Segunda devolução, com o crédito já todo estornado: vai para o dinheiro.
    expect(suggestRefunds('return', 2000, mixed, { credit: 6000, cash: 1000 })).toEqual([
      { method: 'cash', amountCents: 2000 },
    ]);
  });

  it('confere: soma igual, formas válidas e sem repetir; tira as zeradas', () => {
    expect(
      checkRefunds(1000, [
        { method: 'pix', amountCents: 1000 },
        { method: 'cash', amountCents: 0 },
      ]),
    ).toEqual({ ok: true, refunds: [{ method: 'pix', amountCents: 1000 }] });
    expect(checkRefunds(1000, [{ method: 'pix', amountCents: 900 }])).toMatchObject({ ok: false });
    expect(
      checkRefunds(1000, [
        { method: 'pix', amountCents: 500 },
        { method: 'pix', amountCents: 500 },
      ]),
    ).toMatchObject({ ok: false });
    expect(checkRefunds(1000, [{ method: 'cash', amountCents: -1 }])).toMatchObject({ ok: false });
    expect(checkRefunds(0, [])).toEqual({ ok: true, refunds: [] });
  });
});
