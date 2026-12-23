// Lembrete de exportação para o Drive: aparece quando a última exportação tem mais
// de N dias (padrão 7), ou se nunca houve exportação. Também com a última "no futuro": o
// relógio do PC esteve fora de hora, e não dá para saber quanto tempo passou.
import { isInTheFuture } from './schedule.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export function isExportReminderDue(lastExportAt: Date | null, now: Date, days: number): boolean {
  return (
    lastExportAt === null ||
    isInTheFuture(lastExportAt, now) ||
    now.getTime() - lastExportAt.getTime() > days * DAY_MS
  );
}
