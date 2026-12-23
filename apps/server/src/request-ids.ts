// Identificador do pedido: gerado na tela e o mesmo no reenvio, para
// que um pedido repetido depois de a resposta se perder devolva o que já foi gravado em vez
// de gravar de novo. A impressão digital (SHA-256 do conteúdo) recusa o mesmo identificador
// com outro conteúdo.
import { createHash } from 'node:crypto';
import { AppError } from './errors.ts';

const CLIENT_ID = /^[A-Za-z0-9-]{8,64}$/;

/** O identificador, conferido; `null` quando não veio (pedidos de antes da 1.0.0). */
export function requestClientId(value: string | null | undefined, code: string): string | null {
  if (value === undefined || value === null) return null;
  if (!CLIENT_ID.test(value)) throw new AppError(code, 'Identificador do pedido inválido.');
  return value;
}

/** SHA-256 do conteúdo do pedido, numa forma fixa (a mesma ordem de campos sempre). */
export function requestFingerprint(content: unknown): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/** Erro do mesmo identificador com outro conteúdo. */
export function reusedRequest(code: string, message: string): AppError {
  return new AppError(code, message, { status: 409 });
}
