import { describe, expect, it } from 'vitest';
import { divideRoundHalfUp, multiplySafe } from './integers.ts';

describe('divideRoundHalfUp (arredondamento comercial)', () => {
  it.each([
    [10, 4, 3], // 2,5 → 3
    [9, 4, 2], // 2,25 → 2
    [11, 4, 3], // 2,75 → 3
    [-10, 4, -3], // −2,5 → −3 (metade se afasta do zero)
    [10, -4, -3],
    [-9, -4, 2],
    [1, 3, 0],
    [2, 3, 1],
    [0, 7, 0],
    [1000, 1000, 1],
  ])('%i ÷ %i = %i', (numerator, denominator, expected) => {
    expect(divideRoundHalfUp(numerator, denominator)).toBe(expected);
  });

  it('não devolve −0', () => {
    expect(Object.is(divideRoundHalfUp(-1, 3), 0)).toBe(true);
  });

  it('é exato perto do limite seguro, onde a divisão em ponto flutuante erra', () => {
    const denominator = 2_000_001;
    const quotient = Math.floor(Number.MAX_SAFE_INTEGER / denominator) - 1;
    // Resto logo abaixo da metade: o certo é arredondar para baixo. Em ponto flutuante,
    // numerator / denominator vira exatamente quociente + 0,5 e arredondaria para cima.
    const numerator = quotient * denominator + (denominator - 1) / 2;
    expect(Math.round(numerator / denominator)).toBe(quotient + 1);
    expect(divideRoundHalfUp(numerator, denominator)).toBe(quotient);
  });

  it('recusa divisão por zero e números não inteiros', () => {
    expect(() => divideRoundHalfUp(1, 0)).toThrow(RangeError);
    expect(() => divideRoundHalfUp(1.5, 2)).toThrow(RangeError);
    expect(() => divideRoundHalfUp(1, 0.5)).toThrow(RangeError);
  });
});

describe('multiplySafe', () => {
  it('multiplica inteiros', () => {
    expect(multiplySafe(1290, 3000)).toBe(3_870_000);
  });

  it('falha em vez de perder precisão', () => {
    expect(() => multiplySafe(Number.MAX_SAFE_INTEGER, 2)).toThrow(RangeError);
    expect(() => multiplySafe(0.1, 3)).toThrow(RangeError);
  });
});
