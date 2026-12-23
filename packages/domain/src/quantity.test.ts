import { describe, expect, it } from 'vitest';
import { formatQuantity, parseQuantity, unitsToMilli } from './quantity.ts';

describe('quantidade em milésimos', () => {
  it('converte unidades inteiras', () => {
    expect(unitsToMilli(3)).toBe(3000);
    expect(() => unitsToMilli(1.5)).toThrow(RangeError);
  });

  it.each([
    [3000, '3'],
    [1_000_000, '1.000'],
    [-2000, '-2'],
  ])('formata %i como "%s"', (qty, text) => {
    expect(formatQuantity(qty)).toBe(text);
  });

  it('formata fração só em unidade fracionável', () => {
    expect(formatQuantity(350, { fractional: true })).toBe('0,350');
    expect(formatQuantity(1500, { fractional: true })).toBe('1,500');
    expect(() => formatQuantity(350)).toThrow(RangeError);
  });

  it.each([
    ['3', 3000],
    [' 12 ', 12_000],
    ['1000', 1_000_000],
  ])('lê unidade inteira "%s" → %i', (text, qty) => {
    expect(parseQuantity(text)).toBe(qty);
  });

  it.each(['0', '1,5', '1.5', '-1', 'abc', ''])('recusa "%s" em unidade inteira', (text) => {
    expect(parseQuantity(text)).toBeNull();
  });

  it.each([
    ['0,350', 350],
    ['0,35', 350],
    ['1,5', 1500],
    ['1.5', 1500],
    ['2', 2000],
  ])('lê quantidade fracionada "%s" → %i', (text, qty) => {
    expect(parseQuantity(text, { fractional: true })).toBe(qty);
  });

  it.each(['0', '0,000', '1,2345', '-0,5', '1,'])('recusa "%s" fracionado', (text) => {
    expect(parseQuantity(text, { fractional: true })).toBeNull();
  });
});
