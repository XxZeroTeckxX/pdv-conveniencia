import { describe, expect, it } from 'vitest';
import { isExportReminderDue } from './export-reminder.ts';

const exported = new Date('2026-12-01T20:00:00Z');
const daysLater = (days: number, ms = 0) => new Date(exported.getTime() + days * 86_400_000 + ms);

describe('lembrete de exportação', () => {
  it('sem nenhuma exportação, o lembrete aparece', () => {
    expect(isExportReminderDue(null, exported, 7)).toBe(true);
  });

  it('com o prazo de 7 dias: não aparece com 7 dias, aparece passando de 7 (com 8 dias, sim)', () => {
    expect(isExportReminderDue(exported, daysLater(7), 7)).toBe(false);
    expect(isExportReminderDue(exported, daysLater(7, 1), 7)).toBe(true);
    expect(isExportReminderDue(exported, daysLater(8), 7)).toBe(true);
    expect(isExportReminderDue(exported, daysLater(8), 10)).toBe(false);
  });
});

describe('relógio fora de hora', () => {
  it('última exportação "no futuro": o lembrete aparece', () => {
    const now = new Date('2026-12-18T13:00:00Z');
    expect(isExportReminderDue(new Date('2027-06-01T13:00:00Z'), now, 7)).toBe(true);
  });
});
