import { describe, expect, it } from 'vitest';
import { runConnectionLoop, type ConnectionLoop } from './connection-loop.ts';

/** Laço de mentira: cada tentativa faz o que `attempts` mandar. */
function fakeLoop(
  attempts: ((attempt: number) => Promise<boolean>)[],
  options: { offlineFails?: boolean } = {},
) {
  const events: string[] = [];
  let destroyed = false;
  const loop: ConnectionLoop = {
    isDestroyed: () => destroyed,
    tryOnce: (attempt) => {
      events.push(`tentativa ${String(attempt)}`);
      const next = attempts[attempt - 1];
      if (next === undefined) {
        destroyed = true; // acabou o roteiro: a janela "fecha"
        return Promise.resolve(false);
      }
      return next(attempt);
    },
    showOffline: (attempt, problem) => {
      events.push(`sem conexão ${String(attempt)}: ${problem}`);
      return options.offlineFails === true
        ? Promise.reject(new Error('a tela também falhou'))
        : Promise.resolve();
    },
    sleep: () => {
      events.push('espera');
      return Promise.resolve();
    },
  };
  return { loop, events };
}

describe('laço de conexão do app do caixa', () => {
  it('um erro numa tentativa mostra "sem conexão" e tenta de novo', async () => {
    // Ex.: o servidor respondeu à sonda e reiniciou antes de a página carregar.
    const { loop, events } = fakeLoop([
      () => Promise.reject(new Error('ERR_CONNECTION_REFUSED')),
      () => Promise.resolve(true),
    ]);

    expect(await runConnectionLoop(loop)).toBe(true);
    expect(events).toEqual([
      'tentativa 1',
      'sem conexão 1: ERR_CONNECTION_REFUSED',
      'espera',
      'tentativa 2',
    ]);
  });

  it('nem um erro ao mostrar a tela de sem conexão para o laço', async () => {
    const { loop, events } = fakeLoop(
      [() => Promise.reject(new Error('falhou')), () => Promise.resolve(true)],
      { offlineFails: true },
    );
    expect(await runConnectionLoop(loop)).toBe(true);
    expect(events.at(-1)).toBe('tentativa 2');
  });

  it('sem servidor, espera e tenta de novo; para quando a janela fecha', async () => {
    const { loop, events } = fakeLoop([() => Promise.resolve(false), () => Promise.resolve(false)]);
    expect(await runConnectionLoop(loop)).toBe(false);
    // Na 3ª tentativa a janela fecha: depois da espera, o laço para.
    expect(events).toEqual([
      'tentativa 1',
      'espera',
      'tentativa 2',
      'espera',
      'tentativa 3',
      'espera',
    ]);
  });
});
