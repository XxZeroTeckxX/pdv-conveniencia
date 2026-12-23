// Datas na interface em dd/mm/aaaa; no banco, `AAAA-MM-DD` (datas) e ISO-8601 em UTC
// (data e hora). O fuso da loja é o de São Paulo.

export const STORE_TIME_ZONE = 'America/Sao_Paulo';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/**
 * Ano de 2000 a 2099, com 4 dígitos ou com 2, igual em toda tela. "0227" no lugar de
 * "2027" virava uma data de dois mil anos atrás, que quebrava a gravação.
 */
const BR_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(?:20)?(\d{2})$/;
/** Só os algarismos, como se digita com pressa: "181226" ou "18122026". */
const BR_DIGITS = /^(\d{2})()(\d{2})(?:20)?(\d{2})$/;

function isRealDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/** Data do pedido ou do endereço ("2026-12-18") deste século, que existe no calendário? */
export function isIsoDate(text: string): boolean {
  const match = ISO_DATE.exec(text);
  if (match === null || !text.startsWith('20')) return false;
  return isRealDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** "2026-12-18" → "18/12/2026". */
export function formatDate(isoDate: string): string {
  const match = ISO_DATE.exec(isoDate);
  if (!match || !isRealDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new RangeError(`Data inválida: ${isoDate}`);
  }
  return `${match[3] ?? ''}/${match[2] ?? ''}/${match[1] ?? ''}`;
}

/**
 * "18/12/2026", "18/12/26", "18.12.2026" ou "181226" → "2026-12-18"; `null` se não for uma
 * data real (ex.: 31/02/2026) ou se o ano não for deste século.
 */
export function parseDate(text: string): string | null {
  const typed = text.trim();
  const match = BR_DATE.exec(typed) ?? BR_DIGITS.exec(typed);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[3]);
  const year = 2000 + Number(match[4]);
  if (!isRealDate(year, month, day)) return null;
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** "2026-12-19T02:30:00Z" → "18/12/2026 23:30" no horário da loja. */
export function formatDateTime(isoTimestamp: string, timeZone: string = STORE_TIME_ZONE): string {
  const instant = new Date(isoTimestamp);
  if (Number.isNaN(instant.getTime())) {
    throw new RangeError(`Data e hora inválidas: ${isoTimestamp}`);
  }
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('day')}/${part('month')}/${part('year')} ${part('hour')}:${part('minute')}`;
}

/**
 * Só a data (dd/mm/aaaa) de um instante, no horário da loja:
 * 2026-12-13T02:30:00Z → 12/12/2026. `formatDate` é para datas sem hora.
 */
export function formatLocalDate(isoTimestamp: string, timeZone: string = STORE_TIME_ZONE): string {
  return formatDateTime(isoTimestamp, timeZone).slice(0, 10);
}
