import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cartTotalCents,
  lineQtyMilli,
  lineTotalCents,
  paymentFeeCents,
  paymentStatus,
  removeLine,
  settlePayments,
  type CartLine,
} from './cart.ts';

const COCA: Omit<CartLine, 'packs'> = {
  productId: 1,
  code: '7894900011517',
  factorMilli: 1000,
  description: 'Coca-Cola Lata 350ml',
  unitPriceCents: 600,
};
const COCA_FARDO: Omit<CartLine, 'packs'> = {
  ...COCA,
  code: '17894900011514',
  factorMilli: 12_000,
  description: 'Coca-Cola Lata 350ml (Fardo 12)',
  unitPriceCents: 6500,
};

describe('carrinho', () => {
  it('o mesmo código soma na linha; outro código do produto é outra linha', () => {
    let { lines, index } = addToCart([], COCA, 1);
    expect(index).toBe(0);
    ({ lines, index } = addToCart(lines, COCA, 2));
    expect(index).toBe(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.packs).toBe(3);
    ({ lines, index } = addToCart(lines, COCA_FARDO, 1));
    expect(index).toBe(1);
    expect(lines.map((line) => line.packs)).toEqual([3, 1]);
    expect(lines.map(lineQtyMilli)).toEqual([3000, 12_000]);
    expect(lines.map(lineTotalCents)).toEqual([1800, 6500]);
    expect(cartTotalCents(lines)).toBe(8300);
    expect(removeLine(lines, 0).map((line) => line.code)).toEqual(['17894900011514']);
  });

  it('limites de quantidade', () => {
    expect(() => addToCart([], COCA, 0)).toThrow(/maior que zero/);
    const { lines } = addToCart([], COCA, 9999);
    expect(() => addToCart(lines, COCA, 1)).toThrow('Cabem até 9.999 de cada produto numa venda.');
  });
});

describe('pagamento', () => {
  it('dinheiro com troco', () => {
    expect(settlePayments(1850, [{ method: 'cash', amountCents: 5000 }])).toEqual({
      ok: true,
      payments: [{ method: 'cash', amountCents: 1850, tenderedCents: 5000, changeCents: 3150 }],
      changeCents: 3150,
    });
  });

  it('pagamento misto: Pix e o resto em dinheiro, com troco só do dinheiro', () => {
    const result = settlePayments(3000, [
      { method: 'pix', amountCents: 1000 },
      { method: 'cash', amountCents: 5000 },
    ]);
    expect(result).toEqual({
      ok: true,
      payments: [
        { method: 'pix', amountCents: 1000, tenderedCents: 1000, changeCents: 0 },
        { method: 'cash', amountCents: 2000, tenderedCents: 5000, changeCents: 3000 },
      ],
      changeCents: 3000,
    });
  });

  it('troco sai do último dinheiro para o primeiro', () => {
    const result = settlePayments(3000, [
      { method: 'cash', amountCents: 2000 },
      { method: 'cash', amountCents: 2000 },
    ]);
    expect(result.ok && result.payments.map((p) => [p.amountCents, p.changeCents])).toEqual([
      [2000, 0],
      [1000, 1000],
    ]);
  });

  it('valor exato em cartão; não há troco de cartão nem de Pix', () => {
    expect(settlePayments(1000, [{ method: 'credit', amountCents: 1000 }])).toMatchObject({
      ok: true,
      changeCents: 0,
    });
    expect(settlePayments(1000, [{ method: 'debit', amountCents: 1001 }])).toMatchObject({
      ok: false,
      code: 'PAYMENT_NON_CASH_EXCEEDS',
    });
    expect(
      settlePayments(1000, [
        { method: 'pix', amountCents: 600 },
        { method: 'credit', amountCents: 600 },
      ]),
    ).toMatchObject({ ok: false, code: 'PAYMENT_NON_CASH_EXCEEDS' });
  });

  it('pagamento que não cobre o total e pagamento inválido', () => {
    expect(settlePayments(1000, [{ method: 'cash', amountCents: 999 }])).toMatchObject({
      ok: false,
      code: 'PAYMENT_NOT_ENOUGH',
    });
    expect(settlePayments(1000, [])).toMatchObject({ ok: false, code: 'PAYMENT_INVALID' });
    expect(settlePayments(1000, [{ method: 'cash', amountCents: 0 }])).toMatchObject({
      ok: false,
      code: 'PAYMENT_INVALID',
    });
    expect(settlePayments(1000, [{ method: 'cash', amountCents: 10.5 }])).toMatchObject({
      ok: false,
      code: 'PAYMENT_INVALID',
    });
  });

  it('situação enquanto digita: falta, troco e cartão demais', () => {
    expect(paymentStatus(1000, [])).toEqual({
      paidCents: 0,
      remainingCents: 1000,
      changeCents: 0,
      nonCashExceeds: false,
    });
    expect(paymentStatus(1000, [{ method: 'cash', amountCents: 2000 }])).toMatchObject({
      remainingCents: 0,
      changeCents: 1000,
    });
    expect(paymentStatus(1000, [{ method: 'pix', amountCents: 2000 }]).nonCashExceeds).toBe(true);
  });

  it('taxa arredondada no centavo', () => {
    expect(paymentFeeCents(1000, 199)).toBe(20); // 19,9 → 20
    expect(paymentFeeCents(1000, 0)).toBe(0);
    expect(paymentFeeCents(333, 150)).toBe(5); // 4,995 → 5
  });
});

describe('valor de pagamento absurdo', () => {
  it('o servidor recusa pagamento acima de R$ 100.000,00', () => {
    expect(
      settlePayments(1000, [{ method: 'cash', amountCents: 789_123_456_789_000 }]),
    ).toMatchObject({ ok: false, code: 'PAYMENT_INVALID' });
    expect(settlePayments(1000, [{ method: 'cash', amountCents: 10_000_000 }])).toMatchObject({
      ok: true,
    });
  });
});
