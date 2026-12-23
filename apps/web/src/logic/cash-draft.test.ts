// A contagem guardada no computador.
import { beforeEach, describe, expect, it } from 'vitest';
import type { CashReport } from '../api/types.ts';
import {
  CASH_DRAFT_KEY,
  clearCashDraft,
  emptyCashDraft,
  loadCashDraft,
  saveCashDraft,
  type CashDraft,
} from './cash-draft.ts';

const NOW = new Date('2026-12-21T02:40:00.000Z');

function cash(id: number, reopenCount = 0, expectedCashCents = 10_000): CashReport {
  return { session: { id, reopenCount }, summary: { expectedCashCents } } as unknown as CashReport;
}
/** Guarda a contagem começada com R$ 100,00 na gaveta. */
const save = (draft: CashDraft): void => {
  saveCashDraft(storage, cash(7).session, 10_000, draft, NOW);
};

const typed = (changed: Partial<CashDraft> = {}): CashDraft => {
  const empty = emptyCashDraft();
  return {
    ...empty,
    count: { notes: { ...empty.count.notes, '5000': '2' }, coins: '3,50' },
    checked: { ...empty.checked, pix: '120' },
    left: '80',
    note: 'Faltou troco',
    ...changed,
  };
};

const items = new Map<string, string>();
const storage = {
  getItem: (key: string) => items.get(key) ?? null,
  setItem: (key: string, value: string) => void items.set(key, value),
  removeItem: (key: string) => void items.delete(key),
};
beforeEach(() => {
  items.clear();
});

describe('contagem guardada', () => {
  it('volta inteira, com a hora, para o mesmo caixa', () => {
    save(typed());
    expect(loadCashDraft(storage, cash(7))).toEqual({
      draft: typed(),
      savedAt: NOW.toISOString(),
      startCents: 10_000,
      outdated: false,
    });
  });

  it('não vale para outro caixa, nem para o mesmo depois de reaberto', () => {
    save(typed());
    expect(loadCashDraft(storage, cash(8))).toBeNull();
    expect(loadCashDraft(storage, cash(7, 1))).toBeNull();
  });

  it('diz se entrou ou saiu dinheiro depois dela', () => {
    save(typed());
    expect(loadCashDraft(storage, cash(7, 0, 10_500))?.outdated).toBe(true);
    // Mexer num campo não faz a contagem velha passar por nova.
    const again = loadCashDraft(storage, cash(7, 0, 10_500));
    saveCashDraft(storage, cash(7).session, again?.startCents ?? 0, typed({ note: '' }), NOW);
    expect(loadCashDraft(storage, cash(7, 0, 10_500))).toMatchObject({
      startCents: 10_000,
      outdated: true,
    });
  });

  it('em branco não fica guardada; fechar apaga', () => {
    save(typed());
    save(emptyCashDraft());
    expect(items.size).toBe(0);
    save(typed({ note: ' ' }));
    clearCashDraft(storage);
    expect(loadCashDraft(storage, cash(7))).toBeNull();
  });

  it('texto estragado não derruba a tela', () => {
    for (const text of ['{', '[]', '7', '{"sessionId":7,"reopenCount":0,"savedAt":"x"}']) {
      items.set(CASH_DRAFT_KEY, text);
      expect(loadCashDraft(storage, cash(7)), text).toBeNull();
    }
    items.set(
      CASH_DRAFT_KEY,
      '{"sessionId":7,"reopenCount":0,"savedAt":"x","draft":{"count":{"notes":{"5000":3},"coins":"1"}}}',
    );
    expect(loadCashDraft(storage, cash(7))?.draft).toMatchObject({
      count: { notes: { '5000': '', '200': '' }, coins: '1' },
      checked: { pix: '', debit: '', credit: '' },
      left: null,
      note: '',
    });
  });
});
