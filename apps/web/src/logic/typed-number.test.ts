import { describe, expect, it } from 'vitest';
import { moneyProblem, typedUnits, typedWhole, wholeProblem } from './typed-number.ts';

describe('números inteiros digitados', () => {
  it.each([
    ['0', 0],
    ['12', 12],
    [' 7 ', 7],
    ['1.000', 1000],
    ['10.000', 10_000],
    ['999999', 999_999],
  ])('%j vale %i', (text, value) => {
    expect(typedWhole(text)).toBe(value);
  });

  it.each(['', '-3', '2,5', '2.5', '1e3', 'doze', '1.00', '12 34', '0.500'])(
    '%j não vale',
    (text) => {
      expect(typedWhole(text)).toBeNull();
    },
  );

  it('código de barras lido no campo não vira número', () => {
    for (const code of ['78933331', '7891000100103', '78910001001037891000100103']) {
      expect(typedWhole(code)).toBeNull();
      expect(typedUnits(code)).toBeNull();
    }
    expect(typedUnits('3')).toBe(3000);
  });

  it('número grande demais não é "não é um número inteiro"', () => {
    expect(wholeProblem('', 'Digite quantos.')).toBe('Digite quantos.');
    expect(wholeProblem('24', 'x')).toBeNull();
    expect(wholeProblem('1,5', 'x')).toBe('"1,5" não é um número inteiro.');
    for (const text of ['1000000', '1.234.567', '7891000100103']) {
      expect(wholeProblem(text, 'x')).toBe(`"${text}" é demais. Confira o número.`);
    }
  });

  it('valor em reais: diz se falta, se não entendeu ou se passa do limite', () => {
    const problem = (text: string) => moneyProblem('o preço', text, 'Informe o preço.', 1_000_000);
    expect(problem('6,50')).toBeNull();
    expect(problem(' ')).toBe('Informe o preço.');
    expect(problem('0')).toBe('Informe o preço.');
    for (const text of ['4,505', '6,', 'abc']) {
      expect(problem(text)).toBe(`Não entendi o preço "${text}". Ex.: 12,50.`);
    }
    for (const text of ['10.000,01', '7891000100103', 'R$ 12.345.678']) {
      expect(problem(text)).toBe(`Confira o preço: "${text}" passa de R$\u00a010.000,00.`);
    }
  });
});
