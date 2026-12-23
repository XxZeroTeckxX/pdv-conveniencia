// A entrada pela metade guardada no computador.
import { describe, expect, it } from 'vitest';
import {
  addMissed,
  emptyDraft,
  ENTRY_DRAFT_KEY,
  loadDraft,
  nextDraft,
  readsOf,
  saveDraft,
} from './entry-draft.ts';
import { newEntryLine, setPackCost, setPacks } from './entry-form.ts';

const COCA = { id: 1, name: 'Coca-Cola Lata', tracksExpiry: true, priceCents: 450 };
const FARDO = { code: '17894900011514', factorMilli: 12_000, label: 'Fardo 12' };
const NOW = new Date('2026-12-20T21:00:00.000Z');

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe('rascunho da entrada', () => {
  it('volta igual, com o mesmo identificador e chaves novas', () => {
    const storage = memory();
    const line = setPackCost(setPacks(newEntryLine(COCA, FARDO), '3'), '25');
    const draft = { ...emptyDraft(), note: 'Distribuidora', lines: [line] };
    saveDraft(storage, draft, NOW);
    const back = loadDraft(storage);
    expect(back).toMatchObject({
      clientId: draft.clientId,
      note: 'Distribuidora',
      savedAt: NOW.toISOString(),
      lines: [{ productName: 'Coca-Cola Lata', packs: '3', packCost: '25', total: '75,00' }],
    });
    // Uma linha lida depois não pode repetir a chave de uma guardada.
    const keys = [...back.lines, newEntryLine(COCA, null), line].map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('sem nenhuma linha, nada fica guardado, e a próxima é outra entrada', () => {
    const storage = memory();
    const draft = { ...emptyDraft(), lines: [newEntryLine(COCA, null)] };
    saveDraft(storage, draft, NOW);
    expect(storage.data.has(ENTRY_DRAFT_KEY)).toBe(true);
    saveDraft(storage, { ...draft, lines: [] }, NOW);
    expect(storage.data.has(ENTRY_DRAFT_KEY)).toBe(false);
    const next = loadDraft(storage);
    expect(next).toMatchObject({ lines: [], savedAt: null });
    expect(next.clientId).not.toBe(draft.clientId);
  });

  it('o que o leitor mandou e não entrou fica guardado, um aviso por código', () => {
    const storage = memory();
    const missing = { code: '7899999999993', text: 'Nenhum produto', register: '/produtos/novo' };
    const missed = addMissed(addMissed([missing], { code: 'B', text: 'sem rede' }), missing);
    expect(missed.map(({ code }) => code)).toEqual(['B', '7899999999993']);
    // Três caixas passadas são três; procurar de novo não é outra leitura.
    expect(missed.map(readsOf)).toEqual([1, 2]);
    expect(addMissed(missed, { ...missing, reads: 2 }, true).map(readsOf)).toEqual([1, 2]);
    expect(addMissed(missed, { ...missing, reads: 3 }).map(readsOf)).toEqual([1, 5]);
    const draft = { ...emptyDraft(), missed };
    saveDraft(storage, draft, NOW);
    expect(loadDraft(storage).missed).toEqual(missed);
    // Gravada a entrada, só o que foi lido enquanto ela gravava passa para a próxima.
    const late = { code: 'C', text: 'gravando' };
    const next = nextDraft(draft, { ...draft, missed: addMissed(missed, late) });
    expect(next).toMatchObject({ lines: [], missed: [late] });
    expect(next.clientId).not.toBe(draft.clientId);
    // O mesmo código, passado de novo enquanto gravava, também fica para a próxima.
    const again = nextDraft(draft, { ...draft, missed: addMissed(missed, missing) });
    expect(again.missed).toEqual([{ ...missing, reads: 1 }]);
    // Guardado por uma versão anterior, ou estragado: sem a lista, a entrada continua.
    const line = newEntryLine(COCA, FARDO);
    for (const list of [undefined, 'x', [null, { code: 1, text: '' }]]) {
      const text = JSON.stringify({ clientId: 'abc', note: '', lines: [line], missed: list });
      expect(loadDraft(memory({ [ENTRY_DRAFT_KEY]: text }))).toMatchObject({
        clientId: 'abc',
        missed: [],
      });
    }
  });

  it('o fornecedor escrito antes do primeiro produto não se perde', () => {
    const storage = memory();
    saveDraft(storage, { ...emptyDraft(), note: 'Ambev, nota 1234' }, NOW);
    expect(loadDraft(storage)).toMatchObject({ note: 'Ambev, nota 1234', lines: [] });
    saveDraft(storage, { ...emptyDraft(), note: '  ' }, NOW);
    expect(storage.data.has(ENTRY_DRAFT_KEY)).toBe(false);
  });

  it('guardado que não serve vira entrada nova, sem travar a tela', () => {
    const line = newEntryLine(COCA, FARDO);
    for (const text of [
      '{estragado',
      'null',
      '[]',
      JSON.stringify({ clientId: 'abc', note: '', lines: 'x' }),
      JSON.stringify({ clientId: 'abc', note: '', lines: [{ ...line, packs: 3 }] }),
      JSON.stringify({ clientId: 'abc', note: '', lines: [null] }),
    ]) {
      expect(loadDraft(memory({ [ENTRY_DRAFT_KEY]: text }))).toMatchObject({ lines: [] });
    }
  });
});
