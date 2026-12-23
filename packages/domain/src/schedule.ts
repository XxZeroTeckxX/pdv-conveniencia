// Horários fixos no fuso da loja (backups às 03:00 e 15:00). Tudo é calculado a
// partir do fuso, sem supor deslocamento fixo: se o Brasil voltar a ter horário de verão,
// continua certo.
import { STORE_TIME_ZONE } from './dates.ts';

export interface WallTime {
  hour: number;
  minute: number;
}

const WALL_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "03:00" → { hour: 3, minute: 0 }. */
export function parseWallTime(text: string): WallTime {
  const match = WALL_TIME.exec(text);
  if (!match) throw new RangeError(`Horário inválido: "${text}" (use HH:MM)`);
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Data e hora de parede de um instante, no fuso informado. */
export function localParts(instant: Date, timeZone: string = STORE_TIME_ZONE): LocalParts {
  const values: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(instant)) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return {
    year: values.year ?? 0,
    month: values.month ?? 0,
    day: values.day ?? 0,
    hour: values.hour ?? 0,
    minute: values.minute ?? 0,
    second: values.second ?? 0,
  };
}

function offsetMs(instant: Date, timeZone: string): number {
  const p = localParts(instant, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncated = instant.getTime() - (instant.getTime() % 1000);
  return asUtc - truncated;
}

/** Instante em que o relógio da loja marca a data e a hora informadas. */
export function zonedInstant(
  year: number,
  month: number,
  day: number,
  wall: WallTime,
  timeZone: string = STORE_TIME_ZONE,
): Date {
  const guess = Date.UTC(year, month - 1, day, wall.hour, wall.minute);
  const firstOffset = offsetMs(new Date(guess), timeZone);
  let result = guess - firstOffset;
  const secondOffset = offsetMs(new Date(result), timeZone);
  if (secondOffset !== firstOffset) result = guess - secondOffset;
  return new Date(result);
}

/** Os horários de `slots` em ontem, hoje e amanhã (datas da loja), em ordem. */
function candidateInstants(now: Date, slots: readonly WallTime[], timeZone: string): Date[] {
  const today = localParts(now, timeZone);
  const instants: Date[] = [];
  for (const dayShift of [-1, 0, 1]) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + dayShift));
    for (const slot of slots) {
      instants.push(
        zonedInstant(
          date.getUTCFullYear(),
          date.getUTCMonth() + 1,
          date.getUTCDate(),
          slot,
          timeZone,
        ),
      );
    }
  }
  return instants.sort((a, b) => a.getTime() - b.getTime());
}

/** Último horário programado que já passou (inclusive o exato agora). */
export function mostRecentSlot(
  now: Date,
  slots: readonly WallTime[],
  timeZone: string = STORE_TIME_ZONE,
): Date {
  const past = candidateInstants(now, slots, timeZone).filter((t) => t.getTime() <= now.getTime());
  const last = past.at(-1);
  if (last === undefined) throw new RangeError('Nenhum horário programado');
  return last;
}

/** Próximo horário programado, estritamente depois de agora. */
export function nextSlot(
  now: Date,
  slots: readonly WallTime[],
  timeZone: string = STORE_TIME_ZONE,
): Date {
  const next = candidateInstants(now, slots, timeZone).find((t) => t.getTime() > now.getTime());
  if (next === undefined) throw new RangeError('Nenhum horário programado');
  return next;
}

/**
 * Folga para o relógio: uma data até 5 min depois de agora ainda é "agora". Mais que isso é
 * "no futuro": o relógio do PC estava adiantado quando ela foi gravada, ou está atrasado
 * agora.
 */
export const CLOCK_TOLERANCE_MS = 5 * 60_000;

/** A data está depois de agora além da folga: o relógio do PC esteve ou está fora de hora. */
export function isInTheFuture(date: Date, now: Date): boolean {
  return date.getTime() > now.getTime() + CLOCK_TOLERANCE_MS;
}

/**
 * O backup automático está devido se nunca houve um, ou se o último é anterior ao último
 * horário programado que já passou (servidor desligado no horário, por exemplo). Último
 * "no futuro" também conta como devido: o relógio esteve fora de hora.
 */
export function isScheduledRunDue(
  now: Date,
  lastRunAt: Date | null,
  slots: readonly WallTime[],
  timeZone: string = STORE_TIME_ZONE,
): boolean {
  if (lastRunAt === null || isInTheFuture(lastRunAt, now)) return true;
  return lastRunAt.getTime() < mostRecentSlot(now, slots, timeZone).getTime();
}
