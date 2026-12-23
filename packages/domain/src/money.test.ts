import { describe, expect, it } from 'vitest';
import {
  formatBRL,
  formatCentsNumber,
  MAX_TYPED_CENTS,
  multiplyByQuantity,
  parseBRL,
  sumCents,
} from './money.ts';

describe('dinheiro nunca em ponto flutuante', () => {
  it.each([
    // Em ponto flutuante, cada um destes vira x,99999... ao multiplicar por 100.
    ['0,07', 7],
    ['1,15', 115],
    ['4,35', 435],
    ['1.005,10', 100_510],
    ['19,99', 1999],
  ])('lê "%s" como %i centavos exatos', (text, cents) => {
    expect(parseBRL(text)).toBe(cents);
  });

  it('soma 0,10 + 0,20 = 0,30 exatos', () => {
    const total = sumCents([parseBRL('0,10') ?? 0, parseBRL('0,20') ?? 0]);
    expect(total).toBe(30);
    expect(formatBRL(total)).toBe('R$\u00a00,30');
  });

  it('mil somas de 10 centavos dão exatamente R$ 100,00', () => {
    expect(sumCents(Array.from({ length: 1000 }, () => 10))).toBe(10_000);
  });

  it('recusa valor com fração de centavo', () => {
    expect(() => sumCents([12.9])).toThrow(RangeError);
    expect(() => formatBRL(0.5)).toThrow(RangeError);
    expect(() => multiplyByQuantity(12.9, 1000)).toThrow(RangeError);
  });
});

describe('parseBRL', () => {
  it.each([
    ['12', 1200],
    ['12,9', 1290],
    ['12,90', 1290],
    ['R$\u00a012,90', 1290],
    ['r$12,90', 1290],
    ['  7,5  ', 750],
    [',50', 50],
    ['0', 0],
    ['1.234', 123_400],
    ['1.234,56', 123_456],
    ['1234,56', 123_456],
    ['1.000.000,00', 100_000_000],
    ['12.90', 1290], // teclado numérico: ponto como vírgula
    ['12.9', 1290],
    ['.50', 50], // só os centavos, pelo teclado numérico
  ])('"%s" → %i', (text, cents) => {
    expect(parseBRL(text)).toBe(cents);
  });

  it.each(['', 'abc', '12,345', '12,', '-5', '-5,00', '1.23.4', '12,5,0', '1,234.56', 'R$'])(
    'recusa "%s"',
    (text) => {
      expect(parseBRL(text)).toBeNull();
    },
  );

  it('"0.500" não vira quinhentos reais: milhar não começa por zero', () => {
    for (const text of ['0.500', '00.500', '0.500,00', '012.345']) {
      expect(parseBRL(text), text).toBeNull();
    }
    expect(parseBRL('1.500')).toBe(150_000);
  });
});

describe('formatação em R$', () => {
  it.each([
    [0, 'R$\u00a00,00'],
    [5, 'R$\u00a00,05'],
    [1290, 'R$\u00a012,90'],
    [123_456, 'R$\u00a01.234,56'],
    [100_000_000, 'R$\u00a01.000.000,00'],
    [-1290, '−R$\u00a012,90'],
  ])('%i → "%s"', (cents, text) => {
    expect(formatBRL(cents)).toBe(text);
  });

  it('sem símbolo, para campos de digitação', () => {
    expect(formatCentsNumber(123_456)).toBe('1.234,56');
  });

  it('código de barras lido num campo de valor não vira dinheiro', () => {
    expect(parseBRL('1.000.000,00')).toBe(MAX_TYPED_CENTS);
    for (const text of ['1.000.000,01', '7891000100103', '78910001001037891000100103']) {
      expect(parseBRL(text)).toBeNull();
    }
  });

  it('formatar e ler de volta devolve o mesmo valor', () => {
    for (const cents of [0, 1, 99, 100, 1290, 999_999, 99_999_999]) {
      expect(parseBRL(formatBRL(cents))).toBe(cents);
    }
  });
});

describe('multiplyByQuantity', () => {
  it.each([
    [1290, 3000, 3870], // 3 × R$ 12,90
    [999, 333, 333], // 0,333 × R$ 9,99 = 3,32667 → R$ 3,33
    [1000, 500, 500],
    [5, 500, 3], // 0,5 × R$ 0,05 = 2,5 centavos → 3
    [1290, 0, 0],
  ])('%i centavos × %i milésimos = %i centavos', (price, qty, expected) => {
    expect(multiplyByQuantity(price, qty)).toBe(expected);
  });
});
