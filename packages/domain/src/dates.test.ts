import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatLocalDate, isIsoDate, parseDate } from './dates.ts';

describe('datas em dd/mm/aaaa', () => {
  it('formata data do banco', () => {
    expect(formatDate('2026-12-18')).toBe('18/12/2026');
    expect(formatDate('2028-02-29')).toBe('29/02/2028');
  });

  it.each(['2026-13-01', '2026-02-30', '18/12/2026', '2026-1-1'])(
    'recusa data inválida "%s"',
    (text) => {
      expect(() => formatDate(text)).toThrow(RangeError);
    },
  );

  it('diz se a data do endereço existe', () => {
    expect(isIsoDate('2028-02-29')).toBe(true);
    for (const text of ['2026-02-31', '2026-13-01', '0227-03-15', 'todos', ''])
      expect(isIsoDate(text)).toBe(false);
  });

  it.each([
    ['18/12/2026', '2026-12-18'],
    ['1/2/2027', '2027-02-01'],
    ['29/02/2028', '2028-02-29'],
  ])('lê "%s" → "%s"', (text, iso) => {
    expect(parseDate(text)).toBe(iso);
  });

  it.each([
    ['21/12/26', '2026-12-21'],
    [' 5/3/27 ', '2027-03-05'],
    ['29/02/28', '2028-02-29'],
  ])('ano com dois dígitos, como na entrada, em toda tela: "%s"', (text, iso) => {
    expect(parseDate(text)).toBe(iso);
  });

  it.each([
    ['21.12.2026', '2026-12-21'],
    ['21-12-26', '2026-12-21'],
    ['211226', '2026-12-21'],
    ['21122026', '2026-12-21'],
  ])('como se digita com pressa: "%s"', (text, iso) => {
    expect(parseDate(text)).toBe(iso);
  });

  it.each([
    '21/12-26',
    '2112',
    '21/12',
    '311126', // 31 de novembro
    '7891000100103',
    '31/02/2026',
    '29/02/2027',
    '00/01/2026',
    '12/13/2026',
    '2026-12-18',
    '',
    '31/02/26',
    '1/1/026',
    // Ano digitado errado, e não uma data de dois mil anos atrás.
    '15/03/0027',
    '15/03/0227',
    '15/03/1927',
    '15/03/2127',
  ])('recusa "%s"', (text) => {
    expect(parseDate(text)).toBeNull();
  });

  it('mostra data e hora no horário da loja (São Paulo, UTC−3)', () => {
    // 02:30 UTC do dia 19 = 23:30 do dia 18 na loja: a venda da madrugada
    // aparece com a hora local certa.
    expect(formatDateTime('2026-12-19T02:30:00Z')).toBe('18/12/2026 23:30');
    expect(formatDateTime('2026-12-18T21:05:00.000Z')).toBe('18/12/2026 18:05');
  });

  it('recusa data e hora inválidas', () => {
    expect(() => formatDateTime('ontem')).toThrow(RangeError);
  });
});

describe('data de um instante no horário da loja', () => {
  it('a data muda na virada do dia da loja, não na de UTC', () => {
    expect(formatLocalDate('2026-12-19T02:30:00Z')).toBe('18/12/2026');
    expect(formatLocalDate('2026-12-19T03:00:00.000Z')).toBe('19/12/2026');
    expect(() => formatLocalDate('ontem')).toThrow(RangeError);
  });
});
