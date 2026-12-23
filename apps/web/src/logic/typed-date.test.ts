import { describe, expect, it } from 'vitest';
import {
  dateProblem,
  farExpiryProblem,
  newExpiryProblem,
  parseEndDate,
  parsePastDate,
} from './typed-date.ts';

describe('datas digitadas', () => {
  it('diz se falta, se está sem o ano ou se não existe', () => {
    expect(dateProblem('  ', 'Digite a validade.')).toBe('Digite a validade.');
    expect(dateProblem('30/06/2027', 'x')).toBeNull();
    expect(dateProblem('300627', 'x')).toBeNull();
    expect(dateProblem('30/06', 'x')).toBe('Falta o ano em "30/06". Use dd/mm/aaaa.');
    expect(dateProblem('31/11/2027', 'x')).toBe('A data "31/11/2027" não existe. Use dd/mm/aaaa.');
  });

  it('com o ano trocado, manda conferir o ano', () => {
    for (const date of ['30/06/2207', '15/03/0027', '30-06-1927', '30.6.207']) {
      expect(dateProblem(date, 'x')).toBe(`Confira o ano em "${date}". Use dd/mm/aaaa.`);
    }
    expect(dateProblem('31/02/2027', 'x')).toContain('não existe');
  });

  it('sem o ano, a procura entende o dia mais recente', () => {
    expect(parsePastDate('21/12', '2026-12-22')).toBe('2026-12-21');
    expect(parsePastDate('22/12', '2026-12-22')).toBe('2026-12-22');
    expect(parsePastDate('23/12', '2026-12-22')).toBe('2025-12-23');
    expect(parsePastDate('2112', '2027-01-03')).toBe('2026-12-21');
    expect(parsePastDate('5/1', '2027-01-05')).toBe('2027-01-05');
    expect(parsePastDate('21/12/2025', '2026-12-22')).toBe('2025-12-21');
    expect(parsePastDate('31/02', '2026-12-22')).toBeNull();
    expect(parsePastDate('ontem', '2026-12-22')).toBeNull();
  });

  it('sem o ano, o fim do período vem depois do começo', () => {
    const today = '2026-12-22';
    expect(parseEndDate('31/12', '2026-12-01', today)).toBe('2026-12-31');
    expect(parseEndDate('0501', '2026-12-28', today)).toBe('2027-01-05');
    expect(parseEndDate('01/12', '2026-12-01', today)).toBe('2026-12-01');
    expect(parseEndDate('31/12/2025', '2026-12-01', today)).toBe('2025-12-31');
    // Sem o começo, é a mais recente, como na procura.
    expect(parseEndDate('31/12', null, today)).toBe('2025-12-31');
    expect(parseEndDate('31/11', '2026-12-01', today)).toBeNull();
  });
});

describe('validade digitada', () => {
  const today = '2026-12-22';

  it('2072 no lugar de 2027 é recusada; até 10 anos, vale', () => {
    expect(farExpiryProblem('30/06/2072', today)).toBe(
      'A validade 30/06/2072 está longe demais. Confira o ano.',
    );
    expect(farExpiryProblem('23/12/36', today)).toContain('23/12/2036');
    for (const fine of ['22/12/2036', '30/06/2027', '30/06/2020', '30/06', '']) {
      expect(farExpiryProblem(fine, today), fine).toBeNull();
    }
  });

  it('a que está chegando também não pode já ter passado', () => {
    const problem = (text: string) => newExpiryProblem(text, 'Digite a validade.', today);
    expect(problem('')).toBe('Digite a validade.');
    expect(problem('30/06')).toContain('Falta o ano');
    expect(problem('21/12/2026')).toBe('A validade já passou. Confira a data.');
    expect(problem('22/12/2026')).toBeNull();
    expect(problem('30/06/2072')).toContain('longe demais');
  });
});
