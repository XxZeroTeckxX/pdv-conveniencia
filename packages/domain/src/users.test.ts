import { describe, expect, it } from 'vitest';
import { formatBps, parseBps, PAYMENT_METHOD_LABELS, PAYMENT_METHODS } from './payments.ts';
import { isValidPin, normalizeUserName } from './users.ts';

describe('usuários', () => {
  it('PIN tem exatamente 4 dígitos', () => {
    expect(isValidPin('0000')).toBe(true);
    expect(isValidPin('1234')).toBe(true);
    for (const pin of ['123', '12345', '12a4', ' 1234', '', '１２３４']) {
      expect(isValidPin(pin)).toBe(false);
    }
  });

  it('nome sem espaços sobrando, de 1 a 40 caracteres', () => {
    expect(normalizeUserName('  Maria   da  Silva ')).toBe('Maria da Silva');
    expect(normalizeUserName('   ')).toBeNull();
    expect(normalizeUserName('x'.repeat(41))).toBeNull();
    expect(normalizeUserName('x'.repeat(40))).toBe('x'.repeat(40));
  });
});

describe('formas de pagamento e taxas', () => {
  it('as quatro formas da loja, com nome em português', () => {
    expect(PAYMENT_METHODS).toEqual(['cash', 'pix', 'debit', 'credit']);
    expect(PAYMENT_METHODS.map((method) => PAYMENT_METHOD_LABELS[method])).toEqual([
      'Dinheiro',
      'Pix',
      'Débito',
      'Crédito',
    ]);
  });

  it('taxa em pontos-base, sem ponto flutuante', () => {
    expect(parseBps('1,5')).toBe(150);
    expect(parseBps('1,50%')).toBe(150);
    expect(parseBps('0')).toBe(0);
    expect(parseBps('2.99')).toBe(299);
    expect(parseBps('100')).toBe(10_000);
    // Como se digita com pressa.
    expect(parseBps(',5')).toBe(50);
    expect(parseBps('3,')).toBe(300);
    for (const empty of ['', '  ', ',', '%', 'abc']) expect(() => parseBps(empty)).toThrow();
    expect(() => parseBps('100,01')).toThrow(/100%/);
    expect(() => parseBps('1,555')).toThrow(/inválida/);
    expect(() => parseBps('-1')).toThrow(/inválida/);
    expect(formatBps(150)).toBe('1,50%');
    expect(formatBps(0)).toBe('0,00%');
  });
});
