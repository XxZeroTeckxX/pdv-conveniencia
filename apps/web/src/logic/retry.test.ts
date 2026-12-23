// Primeira carga da tela de venda: se a consulta do caixa ou do catálogo
// falhava uma vez (servidor reiniciando, manutenção), a tela ficava em "Carregando…" para
// sempre, ou recusava leituras por até 1 minuto.
import { describe, expect, it } from 'vitest';
import { retryUntilLoaded } from './retry.ts';

describe('carga com nova tentativa', () => {
  it('tenta de novo até carregar, avisando cada falha', async () => {
    let calls = 0;
    const failures: number[] = [];
    const result = await retryUntilLoaded(
      () => {
        calls += 1;
        return calls < 3 ? Promise.reject(new Error('sem conexão')) : Promise.resolve('ok');
      },
      {
        wait: () => Promise.resolve(),
        delayMs: 3000,
        cancelled: () => false,
        onFailure: (attempt) => failures.push(attempt),
      },
    );
    expect(result).toBe('ok');
    expect(failures).toEqual([1, 2]);
  });

  it('a tela saiu: para de tentar e devolve null', async () => {
    let cancelled = false;
    const result = await retryUntilLoaded(() => Promise.reject(new Error('fora')), {
      wait: () => {
        cancelled = true;
        return Promise.resolve();
      },
      delayMs: 3000,
      cancelled: () => cancelled,
    });
    expect(result).toBeNull();
  });
});
