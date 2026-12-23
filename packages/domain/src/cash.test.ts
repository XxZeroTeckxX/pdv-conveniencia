import { describe, expect, it } from 'vitest';
import {
  businessDateEnd,
  businessDateFor,
  cashCountTotal,
  cashDeadline,
  cashDifference,
  cashReopenLimit,
  expectedCashCents,
  formatBusinessDate,
  scheduledClosing,
  shownToday,
  weekdayOf,
} from './cash.ts';
import { DEFAULT_SETTINGS, type StoreDay } from './settings.ts';

// 18/12/2026 é sexta; 20/12/2026, domingo. A loja fica em UTC−3 (sem horário de verão).
const HOURS = DEFAULT_SETTINGS.storeHours;
const FRIDAY = '2026-12-18';
const SUNDAY = '2026-12-20';

function withDay(weekday: number, day: StoreDay): StoreDay[] {
  return HOURS.map((item, index) => (index === weekday ? day : item));
}

describe('valor esperado na gaveta', () => {
  it('fundo + recebido − troco − reembolsos − sangrias + suprimentos', () => {
    expect(
      expectedCashCents({
        openingFloatCents: 10000,
        cashReceivedCents: 25000,
        changeCents: 3150,
        cashRefundsCents: 990,
        withdrawalsCents: 15000,
        suppliesCents: 5000,
      }),
    ).toBe(20860);
  });

  it('só com o fundo, o esperado é o fundo', () => {
    expect(
      expectedCashCents({
        openingFloatCents: 10000,
        cashReceivedCents: 0,
        changeCents: 0,
        cashRefundsCents: 0,
        withdrawalsCents: 0,
        suppliesCents: 0,
      }),
    ).toBe(10000);
  });

  it('diferença: sobra, falta ou confere', () => {
    expect(cashDifference(10050, 10000)).toEqual({ cents: 50, kind: 'over' });
    expect(cashDifference(9900, 10000)).toEqual({ cents: -100, kind: 'short' });
    expect(cashDifference(10000, 10000)).toEqual({ cents: 0, kind: 'match' });
  });
});

describe('contagem por cédula', () => {
  it('soma as notas e as moedas', () => {
    const count = { notes: { '5000': 2, '2000': 3, '200': 1, '10000': 0 }, coinsCents: 350 };
    expect(cashCountTotal(count)).toBe(16550);
  });

  it('sem nada contado, o total é zero', () => {
    expect(cashCountTotal({ notes: {}, coinsCents: 0 })).toBe(0);
  });

  it('recusa cédula que não existe e quantidades inválidas', () => {
    expect(() => cashCountTotal({ notes: { '300': 1 }, coinsCents: 0 })).toThrow(/inexistente/);
    expect(() => cashCountTotal({ notes: { '5000': -1 }, coinsCents: 0 })).toThrow(/notas/);
    expect(() => cashCountTotal({ notes: { '5000': 1.5 }, coinsCents: 0 })).toThrow(/notas/);
    expect(() => cashCountTotal({ notes: { '5000': 10_001 }, coinsCents: 0 })).toThrow(/notas/);
    expect(() => cashCountTotal({ notes: {}, coinsCents: -1 })).toThrow(/moedas/);
    expect(() => cashCountTotal({ notes: {}, coinsCents: 0.5 })).toThrow(/moedas/);
  });
});

describe('fechamento previsto e aviso de caixa aberto', () => {
  it('dia da semana da data, sem depender do fuso', () => {
    expect(weekdayOf(FRIDAY)).toBe(5);
    expect(weekdayOf(SUNDAY)).toBe(0);
    expect(formatBusinessDate(FRIDAY)).toBe('sexta, 18/12/2026');
    expect(formatBusinessDate('2026-12-16')).toBe('quarta, 16/12/2026');
  });

  it('sexta das 18:00 às 02:00 fecha no sábado às 02:00', () => {
    expect(scheduledClosing(FRIDAY, HOURS).toISOString()).toBe('2026-12-19T05:00:00.000Z');
  });

  it('domingo até 00:00 fecha na virada para segunda', () => {
    expect(scheduledClosing(SUNDAY, HOURS).toISOString()).toBe('2026-12-21T03:00:00.000Z');
  });

  it('horário que fecha no mesmo dia', () => {
    const hours = withDay(5, { open: true, opensAt: '08:00', closesAt: '22:00' });
    expect(scheduledClosing(FRIDAY, hours).toISOString()).toBe('2026-12-19T01:00:00.000Z');
  });

  it('dia marcado como fechado: meia-noite do fim da data', () => {
    const hours = withDay(5, { open: false, opensAt: '18:00', closesAt: '02:00' });
    expect(scheduledClosing(FRIDAY, hours).toISOString()).toBe('2026-12-19T03:00:00.000Z');
  });

  it('aviso de sexta: 02:00 + 60 min, no sábado às 03:00', () => {
    const margin = DEFAULT_SETTINGS.openCashWarningMinutes;
    expect(cashDeadline(FRIDAY, HOURS, margin).toISOString()).toBe('2026-12-19T06:00:00.000Z');
  });

  it('margem zero: o aviso vem na hora do fechamento', () => {
    expect(cashDeadline(FRIDAY, HOURS, 0).toISOString()).toBe('2026-12-19T05:00:00.000Z');
  });

  it('usa o fuso informado', () => {
    const tz = 'America/New_York';
    expect(scheduledClosing(FRIDAY, HOURS, tz).toISOString()).toBe('2026-12-19T07:00:00.000Z');
  });
});

describe('até quando dá para reabrir', () => {
  it('sexta até as 02:00: vale a hora do aviso, no sábado às 03:00', () => {
    expect(cashReopenLimit(FRIDAY, HOURS, 60).toISOString()).toBe('2026-12-19T06:00:00.000Z');
  });

  it('loja que fecha às 22:00: até a virada do dia, e não até as 23:00', () => {
    const hours = withDay(5, { open: true, opensAt: '18:00', closesAt: '22:00' });
    expect(cashReopenLimit(FRIDAY, hours, 60).toISOString()).toBe('2026-12-19T03:00:00.000Z');
  });

  it('é o mesmo instante em que a data do caixa deixa de ser a dele, ou o do aviso', () => {
    for (const closesAt of ['12:00', '22:00', '23:30', '00:00', '01:15', '02:00']) {
      const hours = withDay(5, { open: true, opensAt: '18:00', closesAt });
      const limit = cashReopenLimit(FRIDAY, hours, 60).getTime();
      const stillHis = (at: number): boolean =>
        at < cashDeadline(FRIDAY, hours, 60).getTime() ||
        businessDateFor(new Date(at), hours) === FRIDAY;
      expect(stillHis(limit - 1), closesAt).toBe(true);
      expect(stillHis(limit), closesAt).toBe(false);
    }
  });
});

describe('data do caixa', () => {
  it('aberto à tarde: a data de hoje', () => {
    expect(businessDateFor(new Date('2026-12-18T21:00:00Z'), HOURS)).toBe(FRIDAY);
  });

  it('aberto depois da meia-noite, antes do fechamento de sexta (02:00): conta como sexta', () => {
    expect(businessDateFor(new Date('2026-12-19T04:00:00Z'), HOURS)).toBe(FRIDAY);
    expect(businessDateFor(new Date('2026-12-19T04:59:59Z'), HOURS)).toBe(FRIDAY);
  });

  it('a partir do fechamento de sexta, já é sábado', () => {
    expect(businessDateFor(new Date('2026-12-19T05:00:00Z'), HOURS)).toBe('2026-12-19');
  });

  it('domingo fecha à 00:00: segunda às 00:30 já é segunda', () => {
    expect(businessDateFor(new Date('2026-12-21T03:30:00Z'), HOURS)).toBe('2026-12-21');
  });

  it('acaba no instante em que passa a ser a seguinte, feche a loja cedo ou tarde', () => {
    for (const closesAt of ['12:00', '22:00', '23:59', '00:00', '00:30', '02:00', '05:00']) {
      const hours = withDay(5, { open: true, opensAt: '18:00', closesAt });
      const end = businessDateEnd(FRIDAY, hours).getTime();
      expect(businessDateFor(new Date(end - 1), hours), closesAt).toBe(FRIDAY);
      expect(businessDateFor(new Date(end), hours), closesAt).toBe('2026-12-19');
    }
    const closed = withDay(5, { open: false, opensAt: '18:00', closesAt: '02:00' });
    expect(businessDateEnd(FRIDAY, closed).toISOString()).toBe('2026-12-19T03:00:00.000Z');
  });

  it('ontem marcado como fechado: a madrugada é de hoje', () => {
    const hours = withDay(5, { open: false, opensAt: '18:00', closesAt: '02:00' });
    expect(businessDateFor(new Date('2026-12-19T04:00:00Z'), hours)).toBe('2026-12-19');
  });
});

describe('o "hoje" das telas', () => {
  const MONDAY = '2026-12-21';
  const at = (time: string): Date => new Date(`${time}:00-03:00`);

  it('domingo fecha à meia-noite: à 00:06, com o caixa dele, ainda é domingo', () => {
    expect(shownToday(at('2026-12-20T23:59'), HOURS, SUNDAY)).toBe(SUNDAY);
    expect(shownToday(at('2026-12-21T00:06'), HOURS, SUNDAY)).toBe(SUNDAY);
    expect(shownToday(at('2026-12-21T04:59'), HOURS, SUNDAY)).toBe(SUNDAY);
    expect(shownToday(at('2026-12-21T05:00'), HOURS, SUNDAY)).toBe(MONDAY);
  });

  it('caixa de segunda já aberto, nenhum caixa, ou um esquecido há dias: é segunda', () => {
    for (const last of [MONDAY, null, '2026-12-19', '2026-12-22']) {
      expect(shownToday(at('2026-12-21T00:06'), HOURS, last), String(last)).toBe(MONDAY);
    }
    expect(shownToday(at('2026-12-21T20:00'), HOURS, SUNDAY)).toBe(MONDAY);
  });

  it('sexta até as 02:00: a madrugada de sábado é sexta, mesmo sem caixa', () => {
    expect(shownToday(at('2026-12-19T01:00'), HOURS, '2026-12-17')).toBe(FRIDAY);
    expect(shownToday(at('2026-12-19T01:00'), HOURS, null)).toBe(FRIDAY);
    expect(shownToday(at('2026-12-19T02:20'), HOURS, FRIDAY)).toBe(FRIDAY);
    expect(shownToday(at('2026-12-19T02:20'), HOURS, null)).toBe('2026-12-19');
  });
});
