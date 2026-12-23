import { describe, expect, it } from 'vitest';
import {
  isScheduledRunDue,
  localParts,
  mostRecentSlot,
  nextSlot,
  parseWallTime,
  zonedInstant,
} from './schedule.ts';

const BACKUP_SLOTS = [parseWallTime('03:00'), parseWallTime('15:00')];
const at = (iso: string): Date => new Date(iso);

describe('horários no fuso da loja', () => {
  it('lê HH:MM', () => {
    expect(parseWallTime('03:00')).toEqual({ hour: 3, minute: 0 });
    expect(parseWallTime('23:59')).toEqual({ hour: 23, minute: 59 });
  });

  it.each(['3:00', '24:00', '12:60', '', 'meio-dia'])('recusa "%s"', (text) => {
    expect(() => parseWallTime(text)).toThrow(RangeError);
  });

  it('03:00 em São Paulo é 06:00 UTC', () => {
    expect(zonedInstant(2026, 12, 18, { hour: 3, minute: 0 }).toISOString()).toBe(
      '2026-12-18T06:00:00.000Z',
    );
  });

  it('respeita horário de verão quando o fuso tem (Nova York)', () => {
    const tz = 'America/New_York';
    expect(zonedInstant(2026, 1, 15, { hour: 3, minute: 0 }, tz).toISOString()).toBe(
      '2026-01-15T08:00:00.000Z',
    );
    expect(zonedInstant(2026, 7, 15, { hour: 3, minute: 0 }, tz).toISOString()).toBe(
      '2026-07-15T07:00:00.000Z',
    );
  });

  it('dá a data e a hora de parede da loja', () => {
    expect(localParts(at('2026-12-19T02:30:00Z'))).toEqual({
      year: 2026,
      month: 12,
      day: 18,
      hour: 23,
      minute: 30,
      second: 0,
    });
  });
});

describe('horários de backup (03:00 e 15:00)', () => {
  it.each([
    // agora (UTC)              último horário que passou (UTC)
    ['2026-12-18T10:00:00Z', '2026-12-18T06:00:00Z'], // 07:00 local → 03:00 de hoje
    ['2026-12-18T19:00:00Z', '2026-12-18T18:00:00Z'], // 16:00 local → 15:00 de hoje
    ['2026-12-18T04:00:00Z', '2026-12-17T18:00:00Z'], // 01:00 local → 15:00 de ontem
    ['2026-12-18T06:00:00Z', '2026-12-18T06:00:00Z'], // exatamente 03:00
  ])('às %s, o último horário foi %s', (now, expected) => {
    expect(mostRecentSlot(at(now), BACKUP_SLOTS).toISOString()).toBe(at(expected).toISOString());
  });

  it.each([
    ['2026-12-18T10:00:00Z', '2026-12-18T18:00:00Z'], // 07:00 local → 15:00 de hoje
    ['2026-12-18T19:00:00Z', '2026-12-19T06:00:00Z'], // 16:00 local → 03:00 de amanhã
    ['2026-12-18T06:00:00Z', '2026-12-18T18:00:00Z'], // exatamente 03:00 → 15:00
    ['2026-12-31T20:00:00Z', '2027-01-01T06:00:00Z'], // virada de ano
  ])('às %s, o próximo horário é %s', (now, expected) => {
    expect(nextSlot(at(now), BACKUP_SLOTS).toISOString()).toBe(at(expected).toISOString());
  });
});

describe('backup automático devido', () => {
  it('sem nenhum backup, está devido', () => {
    expect(isScheduledRunDue(at('2026-12-18T10:00:00Z'), null, BACKUP_SLOTS)).toBe(true);
  });

  it('com backup depois do último horário, não está devido', () => {
    expect(
      isScheduledRunDue(at('2026-12-18T10:00:00Z'), at('2026-12-18T06:00:05Z'), BACKUP_SLOTS),
    ).toBe(false);
  });

  it('servidor desligado no horário: ao ligar, está devido', () => {
    // Último backup às 15:00 de ontem; o PC ficou desligado às 03:00 e ligou às 09:00.
    expect(
      isScheduledRunDue(at('2026-12-18T12:00:00Z'), at('2026-12-17T18:00:02Z'), BACKUP_SLOTS),
    ).toBe(true);
  });

  it('ficou dias desligado: um backup ao ligar basta', () => {
    const now = at('2026-12-20T12:00:00Z');
    expect(isScheduledRunDue(now, at('2026-12-17T18:00:00Z'), BACKUP_SLOTS)).toBe(true);
    expect(isScheduledRunDue(now, now, BACKUP_SLOTS)).toBe(false);
  });
});

describe('relógio fora de hora', () => {
  it('último backup "no futuro": está devido', () => {
    const now = new Date('2026-12-18T13:00:00Z');
    expect(isScheduledRunDue(now, new Date('2027-06-01T13:00:00Z'), [parseWallTime('03:00')])).toBe(
      true,
    );
  });
});
