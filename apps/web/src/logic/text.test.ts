import { describe, expect, it } from 'vitest';
import {
  amount,
  cashDayAndTime,
  count,
  dayAndTime,
  greeting,
  longDay,
  momentInCash,
  shortDay,
  storeDay,
  timeOf,
} from './text.ts';

const NOW = new Date('2026-12-21T22:00:00.000Z'); // 19:00 na loja

describe('textos das telas', () => {
  it('valor sem R$, com o sinal de menos de verdade', () => {
    expect([amount(123_456), amount(-300), amount(0)]).toEqual(['1.234,56', '−3,00', '0,00']);
  });

  it('plural certo, sem "(s)"', () => {
    expect([count(1, 'item', 'itens'), count(3, 'item', 'itens')]).toEqual(['1 item', '3 itens']);
    expect(count(0, 'venda', 'vendas')).toBe('0 vendas');
  });

  it('cumprimenta pelo horário da loja; a madrugada ainda é noite', () => {
    const at = (utc: string): string => greeting(new Date(`2026-12-21T${utc}:00.000Z`));
    expect([at('12:00'), at('15:00'), at('21:00'), at('04:30')]).toEqual([
      'Bom dia',
      'Boa tarde',
      'Boa noite',
      'Boa noite',
    ]);
  });

  it('datas como se fala; o ano só aparece quando é outro', () => {
    expect(shortDay('2026-12-21', NOW)).toBe('Segunda, 21/12');
    expect(shortDay('2025-12-21', NOW)).toBe('Domingo, 21/12/2025');
    expect(longDay('2026-12-01')).toBe('Terça, 1 de dezembro');
    expect(storeDay('2026-12-22T01:30:00.000Z')).toBe('2026-12-21');
    expect(timeOf('2026-12-21T22:42:00.000Z')).toBe('19:42');
    expect(dayAndTime('2026-12-21T19:01:00.000Z', NOW)).toBe('21/12, 16:01');
    expect(dayAndTime('2025-12-21T19:01:00.000Z', NOW)).toBe('21/12/2025, 16:01');
  });

  it('venda depois da meia-noite: o dia é o do caixa, o mesmo da procura', () => {
    const saturday0050 = '2026-12-19T03:50:00.000Z';
    expect(cashDayAndTime('2026-12-18', saturday0050, NOW)).toBe('18/12, 00:50');
    expect(cashDayAndTime('2025-12-31', '2026-01-01T03:50:00.000Z', NOW)).toBe('31/12/2025, 00:50');
  });

  it('página da venda: o dia do relógio, e o do caixa quando é outro', () => {
    expect(momentInCash('2026-12-18', '2026-12-18T23:42:00.000Z', NOW)).toBe('Sexta, 18/12, 20:42');
    expect(momentInCash('2026-12-18', '2026-12-19T03:50:00.000Z', NOW)).toBe(
      'Sábado, 19/12, 00:50 (caixa de sexta, 18/12)',
    );
  });
});
