// Uma venda, um identificador: nada de venda perdida nem gravada em dobro quando a
// sessão cai, a resposta se perde ou há duas abas abertas.
import { describe, expect, it } from 'vitest';
import type { CartLine } from '@pdv/domain';
import { ApiError } from '../api/client.ts';
import {
  PENDING_SALE_KEY,
  SET_ASIDE_KEY,
  storagePendingStore,
  submitSale,
  type SaleRequest,
} from './pending-sale.ts';
import {
  cartClientId,
  clearSoldCart,
  linesNotSold,
  loadCart,
  loadWaiting,
  saveCart,
  saveWaiting,
  toRequestLines,
  waitsForSale,
} from './sale-state.ts';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

const BEER: CartLine = {
  productId: 1,
  code: 'CERVEJA',
  factorMilli: 1000,
  description: 'Cerveja',
  unitPriceCents: 600,
  packs: 1,
};
const ICE: CartLine = { ...BEER, productId: 2, code: 'GELO', description: 'Gelo' };

const request = (clientId: string, lines: CartLine[] = [BEER]): SaleRequest => ({
  clientId,
  lines: toRequestLines(lines),
  payments: [{ method: 'cash', amountCents: 600 }],
});
const FIRST = 'venda-aaaa-0001';
const SECOND = 'venda-bbbb-0002';
const noWait = (): Promise<void> => Promise.resolve();

describe('a venda que não terminou', () => {
  const META = { savedAt: '2026-12-21T22:00:00.000Z', businessDate: '2026-12-21' };
  const line = { productId: 1, code: 'CERVEJA', packs: 1, unitPriceCents: 600 };
  const whole = { ...request(FIRST), lines: [line] };

  it('o que está estragado no armazenamento não chega à tela', () => {
    const storage = memoryStorage();
    const store = storagePendingStore(storage);
    const broken = [
      null,
      {},
      { request: null },
      { request: { clientId: 'x', lines: [], payments: [] } },
      { request: { ...whole, lines: [null] } },
      { request: { ...whole, payments: null } },
    ];
    const good = { request: whole, ...META, setAsideAt: META.savedAt };
    storage.setItem(SET_ASIDE_KEY, JSON.stringify([...broken, good]));
    expect(store.setAsideList()).toEqual([good]);
    // Sem data, a venda continua na lista.
    storage.setItem(SET_ASIDE_KEY, JSON.stringify([{ ...good, savedAt: 'ontem' }]));
    expect(store.setAsideList()).toMatchObject([{ request: whole, savedAt: null }]);
    for (const text of ['{', 'null', '{}', JSON.stringify({ ...whole, lines: [null] })]) {
      storage.setItem(PENDING_SALE_KEY, text);
      expect(store.load()).toBeNull();
      expect(store.meta()).toBeNull();
    }
  });

  it('identificador do carrinho estragado é trocado, e o certo fica', () => {
    const storage = memoryStorage();
    storage.setItem('pdv.carrinhoId', '{"a":1}');
    saveCart(storage, [BEER]);
    const id = cartClientId(storage);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    saveCart(storage, [BEER, ICE]);
    expect(cartClientId(storage)).toBe(id);
  });

  it('a recusada volta com a data em que foi feita, e a lista a mantém', async () => {
    const storage = memoryStorage();
    storage.setItem(PENDING_SALE_KEY, JSON.stringify({ ...whole, ...META }));
    const store = storagePendingStore(storage);
    const outcome = await submitSale(whole, {
      store,
      wait: noWait,
      send: () => Promise.reject(new ApiError(422, 'PRODUCT_INACTIVE', 'Fora de linha.')),
    });
    expect(outcome).toMatchObject({ kind: 'refused', meta: META });
    expect(store.load()).toBeNull();
    store.keep(whole, META);
    // Outra tela, que não sabe a data, guarda a mesma: continua uma só, com a data.
    store.keep(whole, null);
    expect(store.setAsideList()).toMatchObject([{ request: whole, ...META }]);
  });

  it('a tela que saiu para de insistir, e a venda continua pendente', async () => {
    const store = storagePendingStore(memoryStorage());
    let gone = false;
    let calls = 0;
    const outcome = await submitSale(whole, {
      store,
      wait: () => {
        gone = calls === 2;
        return Promise.resolve();
      },
      stopped: () => gone,
      send: () => {
        calls += 1;
        // Trava de segurança do teste: sem parar, o envio tentaria para sempre.
        if (calls > 10) return Promise.reject(new ApiError(400, 'TESTE_DESISTIU', 'sem limite'));
        return Promise.reject(new ApiError(0, 'NETWORK', 'Sem conexão'));
      },
    });
    expect(outcome).toEqual({ kind: 'left' });
    expect(calls).toBe(2);
    expect(store.load()).toEqual(whole);
  });

  it('a leitura do próximo cliente espera a venda anterior sair da tela', () => {
    const storage = memoryStorage();
    saveCart(storage, [BEER]);
    const scan = { text: 'GELO', after: cartClientId(storage) };
    saveWaiting(storage, [scan]);
    expect(loadWaiting(storage)).toEqual([scan]);
    expect(waitsForSale(storage, scan)).toBe(true);
    expect(waitsForSale(storage, { ...scan, after: null })).toBe(false);
    saveCart(storage, []);
    expect(waitsForSale(storage, scan)).toBe(false);
    saveWaiting(storage, []);
    expect(storage.getItem('pdv.leiturasEsperando')).toBeNull();
    for (const text of ['[', '{}', '[null,{"text":1}]']) {
      storage.setItem('pdv.leiturasEsperando', text);
      expect(loadWaiting(storage)).toEqual([]);
    }
  });
});

describe('sessão que cai durante o envio', () => {
  it('a venda pendente continua guardada, para ir de novo depois do PIN', async () => {
    const store = storagePendingStore(memoryStorage());
    let calls = 0;
    const outcome = await submitSale(request(FIRST), {
      store,
      wait: noWait,
      send: () => {
        calls += 1;
        // A 1ª gravou, mas a resposta se perdeu; quando a rede volta, a sessão já venceu.
        return Promise.reject(
          calls === 1
            ? new ApiError(0, 'NETWORK', 'Sem conexão')
            : new ApiError(401, 'NOT_LOGGED_IN', 'Entre com seu usuário e PIN.'),
        );
      },
    });
    expect(outcome.kind).toBe('stuck');
    expect(calls).toBe(2);
    expect(store.load()?.clientId).toBe(FIRST);
  });
});

describe('a resposta de uma venda não mexe em outra', () => {
  it('a resposta atrasada da primeira não apaga a segunda, que ainda está pendente', async () => {
    const storage = memoryStorage();
    const store = storagePendingStore(storage);
    let answer: (value: string) => void = () => undefined;
    const first = submitSale(request(FIRST), {
      store,
      wait: noWait,
      send: () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    });
    // A pessoa saiu da tela, voltou e concluiu outra venda.
    store.save(request(SECOND, [ICE]));
    answer('gravada');
    await first;
    expect(store.load()?.clientId).toBe(SECOND);
  });

  it('uma venda nova não apaga a que ficou sem resposta: ela vai para a lista de conferir', () => {
    const storage = memoryStorage();
    const store = storagePendingStore(storage);
    store.save(request(FIRST));
    store.save(request(SECOND, [ICE]));
    expect(store.load()?.clientId).toBe(SECOND);
    expect(store.setAsideList().map((item) => item.request.clientId)).toEqual([FIRST]);
    // A resposta da primeira chega: ela sai da lista, e a segunda continua esperando a dela.
    store.clear(FIRST);
    expect(storage.getItem(SET_ASIDE_KEY)).toBeNull();
    expect(store.load()?.clientId).toBe(SECOND);
  });

  it('só limpa o carrinho guardado se ele ainda é o da venda que foi gravada', () => {
    const storage = memoryStorage();
    saveCart(storage, [BEER]);
    const sold = cartClientId(storage);
    saveCart(storage, []);
    saveCart(storage, [ICE]);
    expect(clearSoldCart(storage, sold, [BEER])).toBe('other');
    expect(loadCart(storage)).toEqual([ICE]);
    expect(clearSoldCart(storage, cartClientId(storage), [ICE])).toBe('empty');
    expect(loadCart(storage)).toEqual([]);
  });
});

describe('o que foi passado depois de a venda ser enviada', () => {
  it('fica na tela, como uma venda nova', () => {
    const storage = memoryStorage();
    saveCart(storage, [BEER]);
    const sold = cartClientId(storage);
    saveCart(storage, [{ ...BEER, packs: 3 }, ICE]);
    expect(clearSoldCart(storage, sold, [BEER])).toBe('kept');
    expect(loadCart(storage)).toEqual([{ ...BEER, packs: 2 }, ICE]);
    expect(cartClientId(storage)).not.toBe(sold);
  });

  it('o mesmo produto pelo código e pelo nome são linhas diferentes; o que saiu não volta', () => {
    const byName: CartLine = { ...BEER, code: null, packs: 2 };
    expect(linesNotSold([BEER, byName], [BEER])).toEqual([byName]);
    expect(linesNotSold([BEER], [{ ...BEER, packs: 5 }, ICE])).toEqual([]);
  });
});

describe('um identificador só enquanto a venda está na tela', () => {
  it('mudar os produtos, recarregar ou abrir outra aba mantém o identificador', () => {
    const storage = memoryStorage();
    saveCart(storage, [BEER]);
    const id = cartClientId(storage);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    saveCart(storage, [BEER, ICE]);
    expect(cartClientId(storage)).toBe(id);
  });

  it('a venda seguinte ganha outro', () => {
    const storage = memoryStorage();
    saveCart(storage, [BEER]);
    const id = cartClientId(storage);
    saveCart(storage, []);
    saveCart(storage, [BEER]);
    expect(cartClientId(storage)).not.toBe(id);
  });

  it('guardada para conferir e concluída de novo: é a mesma venda, e sai da lista', async () => {
    const storage = memoryStorage();
    const store = storagePendingStore(storage, PENDING_SALE_KEY);
    saveCart(storage, [BEER]);
    const failed = await submitSale(request(cartClientId(storage)), {
      store,
      wait: noWait,
      maxServerErrors: 1,
      send: () => Promise.reject(new ApiError(500, 'INTERNAL', 'Erro interno do servidor.')),
    });
    expect(failed.kind).toBe('stuck');
    store.setAside();
    const sent: string[] = [];
    await submitSale(request(cartClientId(storage)), {
      store,
      wait: noWait,
      send: (sale) => {
        sent.push(sale.clientId);
        return Promise.resolve('ok');
      },
    });
    expect(sent).toHaveLength(1);
    expect(store.setAsideList()).toEqual([]);
  });
});
