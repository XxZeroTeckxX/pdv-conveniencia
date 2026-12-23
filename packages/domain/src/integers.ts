/** Garante que o valor é um inteiro dentro do limite exato do JavaScript (±2^53 − 1). */
export function assertSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${name} precisa ser um inteiro seguro, recebeu ${String(value)}`);
  }
}

/** Multiplicação de inteiros que falha em vez de perder precisão. */
export function multiplySafe(a: number, b: number): number {
  assertSafeInteger(a, 'Fator');
  assertSafeInteger(b, 'Fator');
  const product = a * b;
  if (!Number.isSafeInteger(product)) {
    throw new RangeError(`Resultado fora do limite seguro: ${String(a)} × ${String(b)}`);
  }
  return product;
}

/**
 * Divisão inteira com arredondamento comercial: a metade se afasta do zero
 * (2,5 → 3; −2,5 → −3). É a única regra de arredondamento do sistema.
 *
 * Usa só operações exatas com inteiros: o resto (`%`) de inteiros seguros é exato, e
 * `(n − resto) ÷ d` é uma divisão sem sobra.
 */
export function divideRoundHalfUp(numerator: number, denominator: number): number {
  assertSafeInteger(numerator, 'Dividendo');
  assertSafeInteger(denominator, 'Divisor');
  if (denominator === 0) {
    throw new RangeError('Divisão por zero');
  }
  const negative = numerator < 0 !== denominator < 0;
  const n = Math.abs(numerator);
  const d = Math.abs(denominator);
  const remainder = n % d;
  const quotient = (n - remainder) / d;
  const rounded = remainder >= d - remainder ? quotient + 1 : quotient;
  return negative && rounded !== 0 ? -rounded : rounded;
}
