// A contagem pela metade fica guardada no computador, como a entrada: sair para
// atender alguém, o F5 ou a sessão que cai não mandam contar a gaveta outra vez. Vale só para o
// caixa que estava aberto, e some ao fechar.
import { CASH_NOTE_VALUES } from '@pdv/domain';
import type { CashReport, CheckedMethod } from '../api/types.ts';
import { CHECKED_METHODS, emptyCountForm, nothingCounted, type CountForm } from './cash-form.ts';

export const CASH_DRAFT_KEY = 'pdv.contagem';

export type CheckedForm = Record<CheckedMethod, string>;

/** O que foi digitado no fechamento. */
export interface CashDraft {
  count: CountForm;
  checked: CheckedForm;
  /** "Fica na gaveta"; `null` enquanto a pessoa não mexe: vale o troco inicial. */
  left: string | null;
  note: string;
}

export interface SavedCashDraft {
  draft: CashDraft;
  /** Quando foi mexida pela última vez. */
  savedAt: string;
  /** Quanto devia haver na gaveta quando ela começou. */
  startCents: number;
  /** Entrou ou saiu dinheiro da gaveta depois disso: a contagem ficou velha. */
  outdated: boolean;
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type OpenCash = Pick<CashReport, 'session' | 'summary'>;

/** De que caixa é a contagem, e quanto devia haver nele quando ela começou. */
interface Stamp {
  sessionId: number;
  reopenCount: number;
  expectedCashCents: number;
}

export function emptyCashDraft(): CashDraft {
  return {
    count: emptyCountForm(),
    checked: { pix: '', debit: '', credit: '' },
    left: null,
    note: '',
  };
}

function isEmpty(draft: CashDraft): boolean {
  return (
    nothingCounted(draft.count) &&
    CHECKED_METHODS.every((method) => draft.checked[method].trim() === '') &&
    draft.left === null &&
    draft.note.trim() === ''
  );
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A contagem guardada deste caixa; `null` se não há, se é de outro ou se não serve. */
export function loadCashDraft(
  storage: DraftStorage,
  { session, summary }: OpenCash,
): SavedCashDraft | null {
  try {
    const saved = JSON.parse(storage.getItem(CASH_DRAFT_KEY) ?? 'null') as
      (Partial<Stamp> & { savedAt: string; draft: Partial<CashDraft> }) | null;
    if (
      saved?.sessionId !== session.id ||
      saved.reopenCount !== session.reopenCount ||
      typeof saved.savedAt !== 'string'
    ) {
      return null;
    }
    const { count, checked, left, note } = saved.draft;
    const draft: CashDraft = {
      count: {
        notes: Object.fromEntries(
          CASH_NOTE_VALUES.map((value) => [String(value), text(count?.notes[String(value)])]),
        ),
        coins: text(count?.coins),
      },
      checked: {
        pix: text(checked?.pix),
        debit: text(checked?.debit),
        credit: text(checked?.credit),
      },
      left: typeof left === 'string' ? left : null,
      note: text(note),
    };
    if (isEmpty(draft)) return null;
    const now = summary.expectedCashCents;
    const startCents = typeof saved.expectedCashCents === 'number' ? saved.expectedCashCents : now;
    return {
      draft,
      savedAt: saved.savedAt,
      startCents,
      outdated: startCents !== now,
    };
  } catch {
    // Texto estragado: começa uma contagem nova.
    return null;
  }
}

/**
 * Guarda a contagem; em branco, não há o que guardar. `startCents` é o de quando ela começou:
 * com o de agora, o aviso de contagem velha sumia a cada tecla.
 */
export function saveCashDraft(
  storage: DraftStorage,
  session: OpenCash['session'],
  startCents: number,
  draft: CashDraft,
  now: Date,
): void {
  if (isEmpty(draft)) storage.removeItem(CASH_DRAFT_KEY);
  else {
    const stamp: Stamp = {
      sessionId: session.id,
      reopenCount: session.reopenCount,
      expectedCashCents: startCents,
    };
    storage.setItem(
      CASH_DRAFT_KEY,
      JSON.stringify({ ...stamp, savedAt: now.toISOString(), draft }),
    );
  }
}

export function clearCashDraft(storage: DraftStorage): void {
  storage.removeItem(CASH_DRAFT_KEY);
}
