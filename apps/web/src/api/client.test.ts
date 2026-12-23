import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, apiSend } from './client.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

async function errorOf(request: Promise<unknown>): Promise<ApiError> {
  try {
    await request;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('devia ter falhado');
}

describe('servidor que não responde', () => {
  it('desiste no prazo, com status 0: a venda reenvia', async () => {
    // O servidor recebe o pedido e nunca responde.
    vi.stubGlobal(
      'fetch',
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          const { signal } = init;
          signal?.addEventListener('abort', () => {
            reject(signal.reason as Error);
          });
        }),
    );
    const error = await errorOf(apiSend('POST', '/x', {}, { timeoutMs: 100 }));
    expect(error).toMatchObject({ status: 0, code: 'TIMEOUT' });
    expect(error.message).toBe('O servidor não respondeu. Tente de novo.');
  }, 3000);

  it('resposta cortada no meio é falta de conexão, e não uma resposta vazia', async () => {
    const cut = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode('{"sale":'));
        controller.error(new TypeError('network error'));
      },
    });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(cut, { status: 200 })));
    expect(await errorOf(apiGet('/x'))).toMatchObject({ status: 0, code: 'NETWORK' });
  });

  it('o erro do servidor continua com a mensagem dele', async () => {
    const body = JSON.stringify({ error: { code: 'X', message: 'Diga o motivo.' } });
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(body, { status: 400 })));
    expect(await errorOf(apiGet('/x'))).toMatchObject({
      status: 400,
      code: 'X',
      message: 'Diga o motivo.',
    });
  });
});
