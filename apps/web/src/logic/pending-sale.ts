// Venda pendente. A venda é guardada no
// armazenamento do app antes de ir ao servidor e reenviada sozinha, com o mesmo
// identificador, até uma resposta definitiva. Ao abrir a tela, a pendente vai antes de
// qualquer venda nova. O servidor garante que o reenvio não grava duas vezes.
//
// A pendente guarda quando e em que dia de caixa foi finalizada. Ao abrir, a de
// outro dia de caixa (ou sem data, ou com o caixa fechado) não vai sozinha: a tela pergunta.
// Um erro do servidor que se repete para o reenvio automático, e a pessoa escolhe entre
// tentar de novo e guardar a venda para conferir (sai da fila e fica numa lista à parte).
import type { PaymentMethod } from '@pdv/domain';
import { ApiError } from '../api/client.ts';

export interface SaleLineRequest {
  productId: number;
  code: string | null;
  packs: number;
  unitPriceCents: number;
}

export interface SaleRequest {
  clientId: string;
  lines: SaleLineRequest[];
  payments: { method: PaymentMethod; amountCents: number }[];
  /** O total que a tela mostrou, com os combos: se mudou, o servidor recusa. */
  expectedTotalCents?: number;
}

export interface PendingMeta {
  /** Quando a venda foi finalizada (a primeira vez que foi guardada). */
  savedAt: string | null;
  /** Data do caixa em que foi finalizada. */
  businessDate: string | null;
}

/** Venda tirada da fila automática para alguém conferir. */
export interface SetAsideSale extends PendingMeta {
  request: SaleRequest;
  setAsideAt: string;
}

export interface PendingStore {
  load: () => SaleRequest | null;
  meta: () => PendingMeta | null;
  /** Guarda; o mesmo pedido de novo (reenvio) mantém a data e o dia de caixa da primeira vez. */
  save: (request: SaleRequest, businessDate?: string | null) => void;
  /** Esquece a venda que teve resposta. Só ela: outra pode ter ficado pendente depois. */
  clear: (clientId: string) => void;
  /** Tira a pendente da fila automática e guarda na lista para conferir. */
  setAside: () => void;
  /** Guarda na lista uma venda recusada que não está mais na tela, com a data em que foi feita. */
  keep: (request: SaleRequest, meta: PendingMeta | null) => void;
  setAsideList: () => SetAsideSale[];
  dropSetAside: (clientId: string) => void;
}

export const PENDING_SALE_KEY = 'pdv.vendaPendente';
export const SET_ASIDE_KEY = 'pdv.vendasParaConferir';

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

type StoredPending = SaleRequest & { savedAt?: string; businessDate?: string | null };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * Venda guardada com a forma certa. Um item estragado no armazenamento não deixava Vender
 * abrir, nem depois de "Limpar a venda em andamento".
 */
function isRequest(value: unknown): value is SaleRequest {
  if (!isObject(value) || typeof value.clientId !== 'string') return false;
  const { lines, payments } = value;
  return (
    Array.isArray(lines) &&
    lines.length > 0 &&
    lines.every(
      (line: unknown) =>
        isObject(line) &&
        Number.isSafeInteger(line.productId) &&
        Number.isSafeInteger(line.packs) &&
        Number.isSafeInteger(line.unitPriceCents),
    ) &&
    Array.isArray(payments) &&
    payments.every(
      (payment: unknown) => isObject(payment) && Number.isSafeInteger(payment.amountCents),
    )
  );
}

/** A data guardada; `null` se não é uma data. */
const dateOf = (value: unknown): string | null =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;

function readStored(storage: KeyValueStorage, key: string): StoredPending | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(key) ?? 'null');
    return isRequest(value) ? value : null;
  } catch {
    return null;
  }
}

/** Só o pedido, sem os campos de controle: é o que vai ao servidor. */
function requestOf(stored: StoredPending): SaleRequest {
  return {
    clientId: stored.clientId,
    lines: stored.lines,
    payments: stored.payments,
    ...(stored.expectedTotalCents === undefined
      ? {}
      : { expectedTotalCents: stored.expectedTotalCents }),
  };
}

function readSetAside(storage: KeyValueStorage): SetAsideSale[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(SET_ASIDE_KEY) ?? '[]');
    return Array.isArray(value)
      ? (value as (Partial<SetAsideSale> | null)[]).flatMap((item) =>
          isRequest(item?.request)
            ? [
                {
                  request: item.request,
                  savedAt: dateOf(item.savedAt),
                  businessDate: item.businessDate ?? null,
                  setAsideAt: dateOf(item.setAsideAt) ?? new Date(0).toISOString(),
                },
              ]
            : [],
        )
      : [];
  } catch {
    return [];
  }
}

/** Guarda no `localStorage` do app (fica no disco do PC do caixa). */
export function storagePendingStore(
  storage: KeyValueStorage,
  key: string = PENDING_SALE_KEY,
  now: () => Date = () => new Date(),
): PendingStore {
  const metaOf = (stored: StoredPending): PendingMeta => ({
    savedAt: dateOf(stored.savedAt),
    businessDate: stored.businessDate ?? null,
  });
  const drop = (clientId: string): void => {
    const list = readSetAside(storage).filter((item) => item.request.clientId !== clientId);
    if (list.length === 0) storage.removeItem(SET_ASIDE_KEY);
    else storage.setItem(SET_ASIDE_KEY, JSON.stringify(list));
  };
  const keep = (request: SaleRequest, meta: PendingMeta | null): void => {
    const all = readSetAside(storage);
    // A mesma venda recusada de novo (outra tela já a guardou): vale a data da primeira vez.
    const before = all.find((item) => item.request.clientId === request.clientId);
    const at = now().toISOString();
    const list = all.filter((item) => item !== before);
    list.push({
      request,
      savedAt: (meta === null ? before?.savedAt : meta.savedAt) ?? null,
      businessDate: (meta ?? before)?.businessDate ?? null,
      setAsideAt: at,
    });
    storage.setItem(SET_ASIDE_KEY, JSON.stringify(list));
  };
  return {
    load: () => {
      const stored = readStored(storage, key);
      if (stored === null) return null;
      return requestOf(stored);
    },
    meta: () => {
      const stored = readStored(storage, key);
      return stored === null ? null : metaOf(stored);
    },
    save: (request, businessDate = null) => {
      const previous = readStored(storage, key);
      const same = previous?.clientId === request.clientId;
      // Outra venda ainda sem resposta (duas abas): vai para a lista, em vez de sumir.
      if (previous !== null && !same) keep(requestOf(previous), metaOf(previous));
      const stored: StoredPending = {
        ...request,
        savedAt: (same ? dateOf(previous.savedAt) : null) ?? now().toISOString(),
        businessDate: same ? (previous.businessDate ?? businessDate) : businessDate,
      };
      storage.setItem(key, JSON.stringify(stored));
    },
    clear: (clientId) => {
      if (readStored(storage, key)?.clientId === clientId) storage.removeItem(key);
      drop(clientId);
    },
    setAside: () => {
      const stored = readStored(storage, key);
      if (stored === null) return;
      keep(requestOf(stored), metaOf(stored));
      storage.removeItem(key);
    },
    keep,
    setAsideList: () => readSetAside(storage),
    dropSetAside: drop,
  };
}

/**
 * A pendente encontrada ao abrir a tela pode ir sozinha? Só se é do mesmo dia de caixa que
 * está aberto. De outro dia, sem data (de antes da 1.0.0) ou com o caixa fechado, a tela
 * pergunta antes: antes, ela entrava sozinha no caixa de outro dia.
 */
export function pendingNeedsQuestion(meta: PendingMeta, openBusinessDate: string | null): boolean {
  return (
    openBusinessDate === null ||
    meta.businessDate === null ||
    meta.businessDate !== openBusinessDate
  );
}

/**
 * A troca rápida (F12) só abre sem venda pendente: com a tela de "Confirmando" por
 * trás, a troca deixava o envio solto, e o carrinho já vendido voltava depois.
 */
export function canQuickSwitch(storage: Pick<Storage, 'getItem'>): boolean {
  return storage.getItem(PENDING_SALE_KEY) === null;
}

/** Total da venda pendente, para mostrar na pergunta. */
export function pendingTotalCents(request: SaleRequest): number {
  return (
    request.expectedTotalCents ??
    request.lines.reduce((sum, line) => sum + line.packs * line.unitPriceCents, 0)
  );
}

/** Troco da venda que está sendo gravada: quem está no caixa já pode separar. */
export function pendingChangeCents(request: SaleRequest): number {
  const received = request.payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  return Math.max(0, received - pendingTotalCents(request));
}

/**
 * Identificador novo da venda (UUID v4). Usa `getRandomValues`, que funciona também sem
 * HTTPS: o app do caixa abre o servidor por `http://` na rede local, onde
 * `crypto.randomUUID` não existe.
 */
export function newClientId(
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> = (bytes) =>
    crypto.getRandomValues(bytes),
): string {
  const bytes = random(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Vale tentar de novo? Sem conexão (status 0) ou erro do servidor (5xx, inclusive a
 * manutenção) sim: o reenvio é seguro. Recusa do servidor (4xx) é resposta definitiva.
 */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === 0 || error.status >= 500;
}

export type SubmitOutcome<T> =
  | { kind: 'done'; result: T }
  /** `meta`: quando a venda foi feita. */
  | { kind: 'refused'; error: ApiError; meta: PendingMeta | null }
  /**
   * Sem resposta sobre a venda, e insistir não resolve: o servidor deu erro várias vezes
   * seguidas, ou a sessão caiu. A pendente fica.
   */
  | { kind: 'stuck'; error: ApiError }
  /** A tela que enviava saiu, e ainda não há resposta. A pendente fica: Vender a envia. */
  | { kind: 'left' };

/** Erro do próprio servidor (5xx, fora a manutenção): repetir não costuma resolver. */
function isServerError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status >= 500 && error.status !== 503;
}

export interface SubmitDeps<T> {
  send: (request: SaleRequest) => Promise<T>;
  store: PendingStore;
  wait: (ms: number) => Promise<void>;
  /** A cada falha que vai ser tentada de novo (para a tela mostrar). */
  onRetry?: (attempt: number, error: unknown) => void;
  retryDelayMs?: number;
  /** Dia do caixa aberto, guardado com a pendente. */
  businessDate?: string | null;
  /**
   * Roda no mesmo passo em que a pendente é apagada, ao gravar: apaga o carrinho
   * guardado mesmo que a tela já tenha saído.
   */
  afterDone?: () => void;
  /** Erros do servidor seguidos antes de parar o reenvio automático (padrão 5). */
  maxServerErrors?: number;
  /**
   * A tela saiu? Aí este envio para de insistir: voltando a Vender, a tela nova cuida da
   * pendente, e os dois insistindo gravavam a venda no caixa do dia seguinte enquanto a tela
   * perguntava por ela.
   */
  stopped?: () => boolean;
}

/**
 * Envia a venda e só volta com uma resposta definitiva: gravada (ou já estava) ou recusada.
 * A pendente fica guardada até lá; recusada, sai (nada foi gravado).
 */
export async function submitSale<T>(
  request: SaleRequest,
  deps: SubmitDeps<T>,
): Promise<SubmitOutcome<T>> {
  deps.store.save(request, deps.businessDate ?? null);
  let serverErrors = 0;
  for (let attempt = 1; ; attempt += 1) {
    try {
      const result = await deps.send(request);
      deps.store.clear(request.clientId);
      deps.afterDone?.();
      return { kind: 'done', result };
    } catch (error) {
      // A sessão caiu: o servidor nem olhou a venda, e uma tentativa anterior pode ter gravado.
      // Ela espera o PIN e vai de novo, com o mesmo identificador.
      if (error instanceof ApiError && error.status === 401) return { kind: 'stuck', error };
      if (!isRetryable(error)) {
        const mine = deps.store.load()?.clientId === request.clientId;
        const meta = mine ? deps.store.meta() : null;
        deps.store.clear(request.clientId);
        return { kind: 'refused', error: error as ApiError, meta };
      }
      // Sem conexão e manutenção continuam sozinhos; o erro do servidor que se repete, não.
      serverErrors = isServerError(error) ? serverErrors + 1 : 0;
      if (isServerError(error) && serverErrors >= (deps.maxServerErrors ?? 5)) {
        return { kind: 'stuck', error };
      }
      deps.onRetry?.(attempt, error);
      await deps.wait(deps.retryDelayMs ?? 2000);
      if (deps.stopped?.() === true) return { kind: 'left' };
    }
  }
}
