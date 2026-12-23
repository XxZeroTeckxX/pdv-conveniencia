// Datas digitadas (dd/mm/aaaa): a mensagem diz se falta, se está sem o ano ou se a data não
// existe.
import { formatDate, parseDate } from '@pdv/domain';

const NO_YEAR = /^(\d{1,2})[/.-](\d{1,2})$|^(\d{2})(\d{2})$/;
/** O sistema lê de 2000 a 2099. */
const ODD_YEAR = /^\d{1,2}[/.-]\d{1,2}[/.-](?!20\d\d$)\d{3,4}$/;

/** O que há de errado com a data digitada: `ask` se falta, ou o que corrigir. */
export function dateProblem(text: string, ask: string): string | null {
  const typed = text.trim();
  if (typed === '') return ask;
  if (parseDate(typed) !== null) return null;
  if (NO_YEAR.test(typed)) return `Falta o ano em "${typed}". Use dd/mm/aaaa.`;
  if (ODD_YEAR.test(typed)) return `Confira o ano em "${typed}". Use dd/mm/aaaa.`;
  return `A data "${typed}" não existe. Use dd/mm/aaaa.`;
}

/** Nada do que a loja vende vale tanto. */
const MAX_EXPIRY_YEARS = 10;

/**
 * Validade longe demais: com 2072 no lugar de 2027, o produto venceria sem a loja saber
 *. Data que falta ou não existe é com o `dateProblem`.
 */
export function farExpiryProblem(text: string, today: string): string | null {
  const date = parseDate(text);
  const limit = `${String(Number(today.slice(0, 4)) + MAX_EXPIRY_YEARS)}${today.slice(4)}`;
  if (date === null || date <= limit) return null;
  return `A validade ${formatDate(date)} está longe demais. Confira o ano.`;
}

/** Validade de mercadoria que está chegando: nem vencida, nem longe demais. */
export function newExpiryProblem(text: string, ask: string, today: string): string | null {
  const problem = dateProblem(text, ask) ?? farExpiryProblem(text, today);
  if (problem !== null) return problem;
  return (parseDate(text) ?? today) < today ? 'A validade já passou. Confira a data.' : null;
}

/**
 * Data de algo que já aconteceu: sem o ano, é a mais recente. As listas mostram "21/12", e a
 * procura recusava o que elas mesmas escreviam.
 */
export function parsePastDate(text: string, today: string): string | null {
  const dayMonth = withoutYear(text);
  if (dayMonth === null) return parseDate(text);
  const year = Number(today.slice(0, 4));
  const latest = parseDate(`${dayMonth}/${String(year)}`);
  return latest !== null && latest <= today ? latest : parseDate(`${dayMonth}/${String(year - 1)}`);
}

/** "28/12" ou "2812" → "28/12"; `null` se tem o ano, ou se não é uma data. */
function withoutYear(text: string): string | null {
  const match = NO_YEAR.exec(text.trim());
  return match === null ? null : `${match[1] ?? match[3] ?? ''}/${match[2] ?? match[4] ?? ''}`;
}

/** O fim de um período: sem o ano, é o primeiro depois do começo ("28/12 a 05/01"). */
export function parseEndDate(text: string, from: string | null, today: string): string | null {
  const dayMonth = withoutYear(text);
  if (dayMonth === null || from === null) return parsePastDate(text, today);
  const year = Number(from.slice(0, 4));
  const first = parseDate(`${dayMonth}/${String(year)}`);
  return first !== null && first >= from ? first : parseDate(`${dayMonth}/${String(year + 1)}`);
}
