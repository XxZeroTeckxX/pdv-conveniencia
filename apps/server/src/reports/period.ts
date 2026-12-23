// Período dos relatórios: de/até pela data do caixa. O que só tem data e
// hora (ajustes de estoque, entradas que acertam o negativo) cai no dia do caixa em que foi
// lançado, a mesma regra de `businessDateFor`: um ajuste à 01:00 de sábado conta na sexta, se
// a loja fecha às 02:00; se ela fecha às 22:00, o das 22:20 ainda é do dia.
import { addDays, businessDateEnd, periodProblem, type ReportPeriod } from '@pdv/domain';
import type { Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { readSettings } from '../settings/settings.ts';

/** Confere o período pedido; recusa com a mensagem do domínio. */
export function requirePeriod(period: ReportPeriod): ReportPeriod {
  const problem = periodProblem(period);
  if (problem !== null) throw new AppError('REPORT_PERIOD_INVALID', problem);
  return period;
}

/** Início e fim (ISO-8601 em UTC, fim excluído) dos dias do caixa do período. */
export function periodInstants(db: Database, period: ReportPeriod): { start: string; end: string } {
  const { storeHours } = readSettings(db);
  return {
    start: businessDateEnd(addDays(period.from, -1), storeHours).toISOString(),
    end: businessDateEnd(period.to, storeHours).toISOString(),
  };
}
