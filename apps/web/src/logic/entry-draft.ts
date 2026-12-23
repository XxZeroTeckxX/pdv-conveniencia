// A entrada pela metade fica guardada no computador, como o carrinho da venda: sair
// para cadastrar um produto, a sessão que cai ou a tela que se recarrega com a versão nova não
// apagam uma nota inteira digitada. Some ao ir para o estoque ou ao apagar.
import { withNewKeys, type EntryLineForm } from './entry-form.ts';
import { newClientId } from './pending-sale.ts';

export const ENTRY_DRAFT_KEY = 'pdv.entrada';

/**
 * Um código lido que não virou linha. Fica na tela até entrar ou a pessoa tirar: quem passa os
 * produtos olha para a caixa, e o aviso sumia na leitura seguinte.
 */
export interface MissedRead {
  code: string;
  /** O produto, quando o cadastro existe (fora de linha). */
  name?: string | undefined;
  text: string;
  /** Endereço do cadastro, quando o produto ainda não existe. */
  register?: string | undefined;
  /** Quantas vezes foi lido: três fardos passados são três. Sem isto, uma. */
  reads?: number | undefined;
}

export const readsOf = (item: MissedRead): number => item.reads ?? 1;

export interface EntryDraft {
  /** O mesmo em toda tentativa de salvar: o servidor não grava duas vezes. */
  clientId: string;
  note: string;
  lines: EntryLineForm[];
  missed: MissedRead[];
  /** Quando foi mexida pela última vez; vazio na entrada nova. */
  savedAt: string | null;
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function emptyDraft(): EntryDraft {
  return { clientId: newClientId(), note: '', lines: [], missed: [], savedAt: null };
}

/**
 * O aviso novo de um código fica no lugar do anterior, e as leituras se somam. `again`: foi
 * procurado de novo, e não lido outra vez.
 */
export function addMissed(
  list: readonly MissedRead[],
  item: MissedRead,
  again = false,
): MissedRead[] {
  const before = list.find(({ code }) => code === item.code);
  const reads = again || before === undefined ? readsOf(item) : readsOf(before) + readsOf(item);
  return [...list.filter(({ code }) => code !== item.code), { ...item, reads }];
}

const TEXTS = ['productName', 'packLabel', 'packs', 'packCost', 'total', 'expiry'] as const;

function isLine(value: unknown): value is EntryLineForm {
  if (typeof value !== 'object' || value === null) return false;
  const line = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(line.key) &&
    Number.isSafeInteger(line.productId) &&
    Number.isSafeInteger(line.packFactorMilli) &&
    typeof line.tracksExpiry === 'boolean' &&
    (line.packCode === null || typeof line.packCode === 'string') &&
    (line.priceCents === undefined || Number.isSafeInteger(line.priceCents)) &&
    (line.costBasis === 'pack' || line.costBasis === 'total') &&
    TEXTS.every((field) => typeof line[field] === 'string')
  );
}

function isMissed(value: unknown): value is MissedRead {
  if (typeof value !== 'object' || value === null) return false;
  const { code, name, text, register, reads } = value as Record<string, unknown>;
  const optional = (item: unknown): boolean => item === undefined || typeof item === 'string';
  return (
    typeof code === 'string' &&
    typeof text === 'string' &&
    optional(name) &&
    optional(register) &&
    (reads === undefined || (Number.isSafeInteger(reads) && Number(reads) > 0))
  );
}

/** Há algo a guardar? O fornecedor pode ser escrito antes do primeiro produto. */
const isEmpty = (draft: Pick<EntryDraft, 'lines' | 'missed' | 'note'>): boolean =>
  draft.lines.length + draft.missed.length === 0 && draft.note.trim() === '';

/** A entrada guardada; uma nova se não há ou se o guardado não serve. */
export function loadDraft(storage: DraftStorage): EntryDraft {
  try {
    const value = JSON.parse(storage.getItem(ENTRY_DRAFT_KEY) ?? 'null') as EntryDraft | null;
    const list: unknown = value?.missed;
    const missed = Array.isArray(list) ? list.filter(isMissed) : [];
    if (
      value !== null &&
      typeof value.clientId === 'string' &&
      typeof value.note === 'string' &&
      Array.isArray(value.lines) &&
      !isEmpty({ ...value, missed }) &&
      value.lines.every(isLine)
    ) {
      return {
        clientId: value.clientId,
        note: value.note,
        lines: withNewKeys(value.lines),
        missed,
        savedAt: typeof value.savedAt === 'string' ? value.savedAt : null,
      };
    }
  } catch {
    // Texto estragado: começa uma entrada nova.
  }
  return emptyDraft();
}

/** Guarda a entrada; sem nada lido nem escrito, não há o que guardar. */
export function saveDraft(storage: DraftStorage, draft: EntryDraft, now: Date): void {
  if (isEmpty(draft)) storage.removeItem(ENTRY_DRAFT_KEY);
  else storage.setItem(ENTRY_DRAFT_KEY, JSON.stringify({ ...draft, savedAt: now.toISOString() }));
}

/**
 * A entrada foi gravada: a próxima começa vazia, menos o que o leitor mandou enquanto esta
 * gravava, que ficou de fora dela.
 */
export function nextDraft(sent: EntryDraft, now: EntryDraft): EntryDraft {
  const known = new Map(sent.missed.map((item) => [item.code, readsOf(item)]));
  const missed = now.missed
    .map((item) => ({ ...item, reads: readsOf(item) - (known.get(item.code) ?? 0) }))
    .filter(({ reads }) => reads > 0);
  return { ...emptyDraft(), missed };
}
