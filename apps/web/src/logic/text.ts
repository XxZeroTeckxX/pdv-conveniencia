// Textos curtos e diretos das telas: valores sem "R$" repetido nas colunas, plural
// certo ("1 item", "3 itens") e datas como se fala ("Segunda, 21/12").
import {
  formatCentsNumber,
  formatDate,
  formatDateTime,
  STORE_TIME_ZONE,
  WEEKDAY_LABELS,
  weekdayOf,
} from '@pdv/domain';

/** 123456 → "1.234,56"; −300 → "−3,00". Para colunas, onde o "R$" só repetiria. */
export function amount(cents: number): string {
  const text = formatCentsNumber(Math.abs(cents));
  return cents < 0 ? `−${text}` : text;
}

/** Uma frase no meio de outra: "Linha 9 (Desodorante): digite a validade." */
export function midSentence(text: string): string {
  return `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/** count(1, 'item', 'itens') → "1 item"; count(3, …) → "3 itens". */
export function count(value: number, one: string, many: string): string {
  return `${String(value)} ${value === 1 ? one : many}`;
}

/** "Bom dia", "Boa tarde" ou "Boa noite", no horário da loja. A madrugada é noite: a loja
 * fecha às 2h. */
export function greeting(now: Date): string {
  const hour = Number(
    new Intl.DateTimeFormat('pt-BR', {
      timeZone: STORE_TIME_ZONE,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(now),
  );
  if (hour >= 5 && hour < 12) return 'Bom dia';
  if (hour >= 12 && hour < 18) return 'Boa tarde';
  return 'Boa noite';
}

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;

/** "2026-12-21" → "Segunda, 21/12" (com o ano só se não for o de agora). */
export function shortDay(isoDate: string, now: Date = new Date()): string {
  return `${WEEKDAY_LABELS[weekdayOf(isoDate)] ?? ''}, ${shortDate(formatDate(isoDate), now)}`;
}

/** "2026-12-21" → "Segunda, 21 de dezembro". */
export function longDay(isoDate: string): string {
  const date = formatDate(isoDate);
  const month = MONTHS[Number(date.slice(3, 5)) - 1] ?? '';
  return `${WEEKDAY_LABELS[weekdayOf(isoDate)] ?? ''}, ${String(Number(date.slice(0, 2)))} de ${month}`;
}

/** Instante → data da loja, "AAAA-MM-DD". */
export function storeDay(isoTimestamp: string): string {
  const text = formatDateTime(isoTimestamp);
  return `${text.slice(6, 10)}-${text.slice(3, 5)}-${text.slice(0, 2)}`;
}

/** Só a hora: "19:42". */
export function timeOf(isoTimestamp: string): string {
  return formatDateTime(isoTimestamp).slice(11);
}

/** "21/12/2026" → "21/12" (com o ano só se não for o de agora). */
function shortDate(date: string, now: Date): string {
  return date.endsWith(formatDateTime(now.toISOString()).slice(6, 10)) ? date.slice(0, 5) : date;
}

/** "21/12, 16:01" (com o ano só se não for o de agora). */
export function dayAndTime(isoTimestamp: string, now: Date = new Date()): string {
  return `${shortDate(formatDateTime(isoTimestamp).slice(0, 10), now)}, ${timeOf(isoTimestamp)}`;
}

/**
 * O dia e a hora do relógio, com o dia do caixa quando ele é outro: "Sábado, 19/12, 00:50
 * (caixa de sexta, 18/12)". A página da venda juntava o dia do caixa com a hora do relógio: com
 * o caixa aberto até a manhã seguinte, a devolução parecia feita antes da venda.
 */
export function momentInCash(
  businessDate: string,
  isoTimestamp: string,
  now: Date = new Date(),
): string {
  const day = storeDay(isoTimestamp);
  const text = `${shortDay(day, now)}, ${timeOf(isoTimestamp)}`;
  return day === businessDate
    ? text
    : `${text} (caixa de ${shortDay(businessDate, now).toLowerCase()})`;
}

/**
 * Só o dia do caixa, na lista em que se procura por ele: a venda da 00:50 é do caixa da noite
 * anterior. A lista mostrava o dia do calendário, e procurar por ele não achava a venda.
 */
export function cashDayAndTime(
  businessDate: string,
  isoTimestamp: string,
  now: Date = new Date(),
): string {
  return `${shortDate(formatDate(businessDate), now)}, ${timeOf(isoTimestamp)}`;
}
