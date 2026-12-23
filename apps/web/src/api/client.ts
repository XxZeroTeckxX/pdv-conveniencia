// Chamadas à API do servidor. Erros sempre chegam como ApiError, com a mensagem em português
// que o próprio servidor mandou.

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** O que o servidor mandou além da mensagem (ex.: os códigos a confirmar). */
  readonly details: Record<string, unknown> | null;

  constructor(
    status: number,
    code: string,
    message: string,
    details: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Monta o erro a partir da resposta do servidor (`{ error: { code, message, details? } }`). */
export function errorFrom(status: number, body: unknown): ApiError {
  if (typeof body === 'object' && body !== null) {
    const error = (body as { error?: unknown }).error;
    if (typeof error === 'object' && error !== null) {
      const { code, message, details } = error as {
        code?: unknown;
        message?: unknown;
        details?: unknown;
      };
      if (typeof code === 'string' && typeof message === 'string') {
        const extra =
          typeof details === 'object' && details !== null
            ? (details as Record<string, unknown>)
            : null;
        return new ApiError(status, code, message, extra);
      }
    }
  }
  return new ApiError(status, 'UNEXPECTED', `O servidor respondeu com erro (${String(status)}).`);
}

/** Avisado quando o servidor diz que a sessão caiu: a tela volta para o login. */
export const SESSION_EXPIRED_EVENT = 'pdv:sessao-caiu';
/** `lostSave`: era uma gravação, que não foi feita; a tela do PIN avisa. */
export type SessionExpired = CustomEvent<{ lostSave: boolean }>;

/** Sem resposta neste tempo, a tela desiste e diz: antes esperava para sempre. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** A venda desiste antes e reenvia sozinha: o reenvio não grava em dobro. */
export const SALE_TIMEOUT_MS = 8_000;
/** Criar e restaurar backup lê e grava o banco inteiro. */
export const BACKUP_TIMEOUT_MS = 10 * 60_000;

interface SendOptions {
  timeoutMs?: number | undefined;
  /** O pedido grava algo que se perde se a sessão tiver caído? */
  saves?: boolean | undefined;
}

async function send<T>(
  url: string,
  init: RequestInit,
  { timeoutMs = REQUEST_TIMEOUT_MS, saves = false }: SendOptions = {},
): Promise<T> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
      ...init,
    });
    // Resposta cortada no meio também é falta de conexão, não uma resposta vazia.
    body = await response.json().catch((reason: unknown) => {
      if (response.ok) throw reason;
      return null;
    });
  } catch (reason) {
    const slow = reason instanceof DOMException && reason.name === 'TimeoutError';
    throw new ApiError(
      0,
      slow ? 'TIMEOUT' : 'NETWORK',
      slow
        ? 'O servidor não respondeu. Tente de novo.'
        : 'Sem conexão com o servidor. Tente de novo.',
    );
  }
  if (!response.ok) {
    const error = errorFrom(response.status, body);
    if (error.code !== 'NOT_LOGGED_IN') throw error;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { lostSave: saves } }));
    }
    if (!saves) throw error;
    // Esta mensagem fica na tela que espera o PIN: "Entre com seu usuário" já não serviria.
    throw new ApiError(
      error.status,
      error.code,
      'A sessão tinha terminado, e isto não foi salvo. Salve de novo.',
    );
  }
  return body as T;
}

/**
 * GET da API. `background`: consulta automática da tela (a cada minuto), que não conta como
 * uso da sessão: sem ninguém usando, a sessão cai no prazo.
 */
export function apiGet<T>(url: string, options: { background?: boolean } = {}): Promise<T> {
  return send<T>(url, {
    method: 'GET',
    ...(options.background === true ? { headers: { 'X-PDV-Background': '1' } } : {}),
  });
}

export function apiSend<T>(
  method: 'POST' | 'PATCH' | 'PUT',
  url: string,
  body?: unknown,
  /** `saves: false`: consulta, ou venda, que espera o PIN e vai de novo sozinha. */
  { timeoutMs, saves = true }: SendOptions = {},
): Promise<T> {
  return send<T>(
    url,
    {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    },
    { timeoutMs, saves },
  );
}

/** Envia um arquivo .zip como corpo (restaurar a partir de arquivo). */
export function apiUploadZip<T>(url: string, file: Blob): Promise<T> {
  return send<T>(
    url,
    { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file },
    { timeoutMs: BACKUP_TIMEOUT_MS, saves: true },
  );
}

/** O servidor recusou porque algo já mudou: vale buscar de novo o que está na tela. */
export function isRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 409 || error.status === 404);
}

/** A mensagem do servidor, ou o texto da tela quando a falha é outra (rede, formato). */
export function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}
