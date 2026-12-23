// Formulários do caixa: somador de cédulas, valores digitados em reais e os
// textos do que sobrou, faltou ou está certo. Tudo em centavos, com as contas do domínio.
import {
  CASH_NOTE_VALUES,
  cashCountTotal,
  formatBRL,
  MAX_CASH_AMOUNT_CENTS,
  MAX_NOTE_COUNT,
  parseBRL,
  type CashCount,
  type CashMovementType,
} from '@pdv/domain';
import type { CheckedMethod } from '../api/types.ts';

/** O que foi digitado em cada cédula (chave: o valor em centavos) e nas moedas. */
export interface CountForm {
  notes: Record<string, string>;
  coins: string;
}

export function emptyCountForm(): CountForm {
  return {
    notes: Object.fromEntries(CASH_NOTE_VALUES.map((value) => [String(value), ''])),
    coins: '',
  };
}

/** 5000 → "R$ 50". */
export function noteLabel(valueCents: number): string {
  return `R$\u00a0${String(valueCents / 100)}`;
}

/** Quantidade de notas digitada: vazio = 0; `null` se não for um inteiro de 0 ao limite. */
export function parseNoteCount(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  if (!/^\d+$/.test(trimmed)) return null;
  const count = Number(trimmed);
  return count <= MAX_NOTE_COUNT ? count : null;
}

/**
 * Valor em reais que pode ficar em branco: vazio = `null`; inválido = `undefined`. Acima do
 * limite do caixa também não vale: o código de barras lido no Pix só era recusado no fim, sem
 * dizer o campo.
 */
export function parseOptionalAmount(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const cents = parseBRL(text);
  return cents === null || cents > MAX_CASH_AMOUNT_CENTS ? undefined : cents;
}

const MINUS = /^\s*[-−]\s*/;

/**
 * O total do Pix ou do cartão no banco ou na maquininha. Aceita o sinal de menos: num dia em
 * que os estornos passam das vendas, saiu mais do que entrou.
 */
export function parseCheckedAmount(text: string): number | null | undefined {
  if (!MINUS.test(text)) return parseOptionalAmount(text);
  const cents = parseOptionalAmount(text.replace(MINUS, ''));
  return cents === null || cents === undefined ? undefined : 0 - cents;
}

/** Nenhum campo do dinheiro foi preenchido (gaveta vazia se diz com um 0). */
export function nothingCounted(form: CountForm): boolean {
  return form.coins.trim() === '' && Object.values(form.notes).every((text) => text.trim() === '');
}

export type CountResult =
  { ok: true; count: CashCount; totalCents: number } | { ok: false; error: string };

/** Monta a contagem do que foi digitado, ou diz o que está errado. */
export function buildCount(form: CountForm): CountResult {
  const notes: Record<string, number> = {};
  for (const value of CASH_NOTE_VALUES) {
    const count = parseNoteCount(form.notes[String(value)] ?? '');
    if (count === null) {
      return { ok: false, error: `Quantidade de notas de ${noteLabel(value)} inválida.` };
    }
    notes[String(value)] = count;
  }
  // Acima do limite, a soma lançava um erro e a tela do fechamento ficava em branco.
  const coins = parseOptionalAmount(form.coins);
  if (coins === undefined) {
    return { ok: false, error: 'Confira o total das moedas. Ex.: 12,50.' };
  }
  const count = { notes, coinsCents: coins ?? 0 };
  return { ok: true, count, totalCents: cashCountTotal(count) };
}

/** Contado − esperado: "Certo", "Sobrou R$ 0,50" ou "Faltou R$ 1,00". */
export function differenceText(differenceCents: number): string {
  if (differenceCents === 0) return 'Certo';
  const value = formatBRL(Math.abs(differenceCents));
  return differenceCents > 0 ? `Sobrou ${value}` : `Faltou ${value}`;
}

/** Maquininha ou banco × sistema. */
export function checkedText(systemCents: number, checkedCents: number | null): string {
  if (checkedCents === null) return 'Não conferido';
  const difference = checkedCents - systemCents;
  if (difference === 0) return 'Certo';
  const value = formatBRL(Math.abs(difference));
  return difference > 0 ? `${value} a mais` : `${value} a menos`;
}

/** Cor da marca: verde (certo), laranja (a mais) ou vermelho (a menos). */
export function differenceColor(differenceCents: number): 'green' | 'orange' | 'red' {
  if (differenceCents === 0) return 'green';
  return differenceCents > 0 ? 'orange' : 'red';
}

export const CHECKED_METHOD_LABELS: Readonly<Record<CheckedMethod, string>> = {
  pix: 'Pix',
  debit: 'Débito',
  credit: 'Crédito',
};

export const CHECKED_METHODS: readonly CheckedMethod[] = ['pix', 'debit', 'credit'];

/**
 * O caixa ficou aberto além da hora de fechar mais a margem? Só a hora não diz de que dia é uma
 * venda ou uma retirada. Vale para o caixa inteiro, para as listas não discordarem.
 */
export function spansDays(report: {
  overdue: boolean;
  session: { deadline: string; closing: { closedAt: string } | null };
}): boolean {
  const { deadline, closing } = report.session;
  return (
    report.overdue || (closing !== null && Date.parse(closing.closedAt) > Date.parse(deadline))
  );
}

/** "R$ 30,00 retirados da gaveta." / "R$ 50,00 colocados na gaveta." */
export function movementDoneText(type: CashMovementType, amountCents: number): string {
  const what = type === 'withdrawal' ? 'retirados da gaveta' : 'colocados na gaveta';
  return `${formatBRL(amountCents)} ${what}.`;
}

export interface SentMovement {
  type: CashMovementType;
  amountCents: number;
  reason: string;
}

/**
 * O lançamento sem resposta entrou? `movements` é a lista de agora (`null`: o caixa já foi
 * fechado) e `known`, os que ela já tinha antes dele.
 */
export function lostMovementText(
  movements: readonly (SentMovement & { id: number })[] | null,
  { sent, known }: { sent: SentMovement; known: readonly number[] },
): { entered: boolean; text: string } {
  if (movements === null) {
    return {
      entered: false,
      text: 'O caixa já foi fechado. Veja em Dias anteriores se o lançamento entrou.',
    };
  }
  const entered = movements.some(
    (movement) =>
      !known.includes(movement.id) &&
      movement.type === sent.type &&
      movement.amountCents === sent.amountCents &&
      movement.reason === sent.reason,
  );
  return entered
    ? { entered, text: `O lançamento entrou: ${movementDoneText(sent.type, sent.amountCents)}` }
    : { entered, text: 'O lançamento não entrou. Faça de novo.' };
}

/** Pix e cartão de um dia: o resultado de cada forma conferida, da pior notícia para a melhor. */
export function checkedMethodsSummary(
  methods: Record<CheckedMethod, { systemCents: number; checkedCents: number | null }>,
): { text: string; color: 'green' | 'orange' | 'red' | null }[] {
  const checked = CHECKED_METHODS.filter((method) => methods[method].checkedCents !== null);
  if (checked.length === 0) return [{ text: 'Não conferido', color: null }];
  const wrong = checked.flatMap((method) => {
    const { systemCents, checkedCents } = methods[method];
    const difference = (checkedCents ?? 0) - systemCents;
    if (difference === 0) return [];
    return [
      {
        text: `${CHECKED_METHOD_LABELS[method]}: ${checkedText(systemCents, checkedCents)}`,
        color: differenceColor(difference),
      },
    ];
  });
  if (wrong.length > 0) return wrong;
  // Só parte conferida: dizer qual, para o resto não parecer certo.
  if (checked.length < CHECKED_METHODS.length) {
    return [
      {
        text: `${checked.map((method) => CHECKED_METHOD_LABELS[method]).join(' e ')}: certo`,
        color: 'green',
      },
    ];
  }
  return [{ text: 'Certo', color: 'green' }];
}
