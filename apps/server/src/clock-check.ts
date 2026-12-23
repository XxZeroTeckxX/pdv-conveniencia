// Relógio do PC fora de hora: o PC não tem internet para acertar a hora sozinho, e a
// bateria da BIOS pode esgotar. Uma data gravada depois de agora (backup, venda) mostra que o
// relógio esteve adiantado ou está atrasado; o administrador vê o aviso para acertá-lo.
import { formatDateTime, isInTheFuture } from '@pdv/domain';
import type { Database } from './db/connection.ts';

export function clockProblemText(what: string, date: Date): string {
  return (
    `O relógio deste computador parece fora de hora: há ${what} de ` +
    `${formatDateTime(date.toISOString())}, depois de agora. Acerte a data e a hora do Windows.`
  );
}

/** A venda mais nova, se estiver "no futuro"; `null` se não houver nenhuma assim. */
export function saleClockProblem(db: Database, now: Date): string | null {
  const row = db.prepare('SELECT max(at) AS at FROM sales').get() as { at: string | null };
  if (row.at === null) return null;
  const at = new Date(row.at);
  return isInTheFuture(at, now) ? clockProblemText('uma venda', at) : null;
}
