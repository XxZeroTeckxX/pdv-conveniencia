import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cartTotalCents,
  paymentStatus,
  type CartLine,
  type PaymentMethod,
} from '@pdv/domain';
import { ApiError } from '../api/client.ts';
import { CatalogIndex, type CatalogCode, type CatalogProduct } from './catalog.ts';
import {
  canQuickSwitch,
  isRetryable,
  newClientId,
  PENDING_SALE_KEY,
  pendingChangeCents,
  pendingNeedsQuestion,
  storagePendingStore,
  submitSale,
  type PendingStore,
  type SaleRequest,
} from './pending-sale.ts';
import {
  paymentSummary,
  setPayment,
  applyPrices,
  canDismissReceipt,
  clearDialogAction,
  lineFromMatch,
  lineFromProduct,
  loadCart,
  receiptWasRead,
  saleDoneText,
  saveCart,
  toRequestLines,
} from './sale-state.ts';
import { lineFromSearch } from './sale-entry.ts';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

const COCA: CatalogProduct = {
  id: 1,
  name: 'Coca-Cola Lata 350ml',
  active: true,
  priceCents: 600,
  codes: [
    {
      code: '7894900011517',
      kind: 'barcode',
      factorMilli: 1000,
      label: null,
      priceCents: 600,
      ownPrice: false,
    },
    {
      code: '17894900011514',
      kind: 'barcode',
      factorMilli: 12_000,
      label: 'Fardo 12',
      priceCents: 6500,
      ownPrice: true,
    },
  ],
};
const [UNIT_CODE, PACK_CODE] = COCA.codes as [CatalogCode, CatalogCode];
const PAO: CatalogProduct = {
  id: 2,
  name: 'Pão Francês',
  active: true,
  priceCents: 75,
  codes: [
    {
      code: 'PAO',
      kind: 'internal',
      factorMilli: 1000,
      label: null,
      priceCents: 75,
      ownPrice: false,
    },
  ],
};

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

describe('catálogo na memória do caixa', () => {
  it('acha pelo código lido, sem diferenciar maiúsculas nem acento', () => {
    const catalog = new CatalogIndex();
    catalog.apply({
      products: [COCA, PAO],
      cursor: '2026-12-20T10:00:00.000Z',
      full: true,
      promotions: [],
    });
    expect(catalog.findByCode('17894900011514')?.code.factorMilli).toBe(12_000);
    expect(catalog.findByCode('pão')?.product.id).toBe(2);
    expect(catalog.findByCode('999')).toBeNull();
    expect(catalog.search('frances pao').map((p) => p.id)).toEqual([2]);
    expect(catalog.search('PAO').map((p) => p.id)).toEqual([2]);
  });

  it('carga do que mudou: preço novo, desativado sai, código que mudou de produto', () => {
    const catalog = new CatalogIndex();
    catalog.apply({
      products: [COCA, PAO],
      cursor: '2026-12-20T10:00:00.000Z',
      full: true,
      promotions: [],
    });
    catalog.apply({
      products: [
        { ...COCA, priceCents: 650, codes: [{ ...UNIT_CODE, priceCents: 650 }] },
        { ...PAO, active: false },
        {
          id: 3,
          name: 'Coca-Cola Fardo',
          active: true,
          priceCents: 6000,
          codes: [{ ...PACK_CODE, priceCents: 6000 }],
        },
      ],
      cursor: '2026-12-20T11:00:00.000Z',
      full: false,
      promotions: [],
    });
    expect(catalog.size).toBe(2);
    expect(catalog.findByCode('7894900011517')?.code.priceCents).toBe(650);
    expect(catalog.findByCode('PAO')).toBeNull();
    expect(catalog.findByCode('17894900011514')?.product.id).toBe(3);
    expect(catalog.cursor).toBe('2026-12-20T11:00:00.000Z');
  });
});

describe('carrinho da tela de venda', () => {
  it('linha pelo código ou pela busca; preço atualizado pelo servidor', () => {
    const catalog = new CatalogIndex();
    catalog.apply({ products: [COCA], cursor: 'x', full: true, promotions: [] });
    const fardo = catalog.findByCode('17894900011514');
    if (fardo === null) throw new Error('fardo sumiu');
    let lines = addToCart([], lineFromMatch(fardo), 1).lines;
    lines = addToCart(lines, lineFromProduct(COCA), 2).lines;
    expect(lines.map((line) => [line.description, line.code, line.unitPriceCents])).toEqual([
      ['Coca-Cola Lata 350ml (Fardo 12)', '17894900011514', 6500],
      ['Coca-Cola Lata 350ml', null, 600],
    ]);
    lines = applyPrices(lines, [{ index: 1, unitPriceCents: 650 }]);
    expect(cartTotalCents(lines)).toBe(7800);
    expect(toRequestLines(lines)).toEqual([
      { productId: 1, code: '17894900011514', packs: 1, unitPriceCents: 6500 },
      { productId: 1, code: null, packs: 2, unitPriceCents: 650 },
    ]);
  });

  it('fardo sem nome de embalagem não aparece igual à unidade', () => {
    const code = { ...COCA.codes[1], label: null } as (typeof COCA.codes)[number];
    const line = lineFromMatch({ product: COCA, code });
    expect(line.description).toBe('Coca-Cola Lata 350ml (Fardo com 12)');
  });

  it('carrinho guardado no app e recuperado depois de recarregar', () => {
    const storage = memoryStorage();
    const lines = addToCart([], lineFromProduct(PAO), 3).lines;
    saveCart(storage, lines);
    expect(loadCart(storage)).toEqual(lines);
    saveCart(storage, []);
    expect(loadCart(storage)).toEqual([]);
    storage.setItem('pdv.carrinho', 'lixo');
    expect(loadCart(storage)).toEqual([]);
  });

  it('carrinho de 50 linhas recalculado bem abaixo de 5 ms no p95 (P2, sem combos)', () => {
    let lines: CartLine[] = [];
    for (let i = 0; i < 50; i += 1) {
      lines = addToCart(
        lines,
        { ...lineFromProduct(PAO), productId: i + 1, code: String(i) },
        1 + (i % 5),
      ).lines;
    }
    const times: number[] = [];
    for (let run = 0; run < 200; run += 1) {
      const start = performance.now();
      const total = cartTotalCents(lines);
      paymentStatus(total, [{ method: 'cash', amountCents: 100_000 }]);
      times.push(performance.now() - start);
    }
    expect(percentile(times, 95)).toBeLessThan(5);
  });
});

describe('pagamento pelas teclas', () => {
  it('em branco completa o que falta; digitado vira o valor da forma; 0 tira', () => {
    let result = setPayment([], 'pix', 1000, 3000);
    expect(result).toEqual({ ok: true, payments: [{ method: 'pix', amountCents: 1000 }] });
    if (!result.ok) throw new Error('recusou');
    result = setPayment(result.payments, 'cash', null, 3000);
    expect(result.ok && result.payments).toEqual([
      { method: 'pix', amountCents: 1000 },
      { method: 'cash', amountCents: 2000 },
    ]);
    if (!result.ok) throw new Error('recusou');
    // A pessoa entregou R$ 50,00: o dinheiro passa a ser 50, e o troco, 30.
    const handed = setPayment(result.payments, 'cash', 5000, 3000);
    expect(handed.ok && handed.payments).toEqual([
      { method: 'pix', amountCents: 1000 },
      { method: 'cash', amountCents: 5000 },
    ]);
    if (!handed.ok) throw new Error('recusou');
    expect(paymentStatus(3000, handed.payments).changeCents).toBe(3000);
    // Em branco, com tudo pago, a forma que já tem valor fica como está.
    expect(setPayment(handed.payments, 'pix', null, 3000)).toEqual(handed);
    expect(setPayment(handed.payments, 'pix', 0, 3000)).toEqual({
      ok: true,
      payments: [{ method: 'cash', amountCents: 5000 }],
    });
  });

  it('Pix e cartão não passam do que falta', () => {
    expect(setPayment([], 'credit', 3001, 3000)).toMatchObject({ ok: false });
    expect(setPayment([{ method: 'cash', amountCents: 2000 }], 'debit', 1500, 3000)).toMatchObject({
      ok: false,
    });
    expect(setPayment([{ method: 'cash', amountCents: 2000 }], 'debit', null, 3000)).toEqual({
      ok: true,
      payments: [
        { method: 'cash', amountCents: 2000 },
        { method: 'debit', amountCents: 1000 },
      ],
    });
    // Trocar o valor do próprio Pix conta o que ele já tinha.
    expect(setPayment([{ method: 'pix', amountCents: 3000 }], 'pix', 2500, 3000)).toEqual({
      ok: true,
      payments: [{ method: 'pix', amountCents: 2500 }],
    });
  });
});

describe('a mesma tecla duas vezes', () => {
  it('não apaga o troco nem muda o que a pessoa digitou', () => {
    const cash = [{ method: 'cash' as const, amountCents: 5000 }];
    expect(setPayment(cash, 'cash', null, 1200)).toEqual({ ok: true, payments: cash });
    // Pix de R$ 10,00 numa venda de R$ 24,00: o 2º toque não vira R$ 24,00 no Pix.
    expect(setPayment([{ method: 'pix', amountCents: 1000 }], 'pix', null, 2400)).toEqual({
      ok: false,
      error: 'Pix já está com R$\u00a010,00. Para mudar, digite o valor e tecle F7.',
    });
  });

  describe('com tudo pago, a pessoa muda de ideia', () => {
    const pay = (parts: Partial<Record<PaymentMethod, number>>) =>
      Object.entries(parts).map(([method, amountCents]) => ({
        method: method as PaymentMethod,
        amountCents,
      }));

    it('uma forma só: a tecla de outra troca', () => {
      expect(setPayment(pay({ debit: 4500 }), 'pix', null, 4500)).toEqual({
        ok: true,
        payments: pay({ pix: 4500 }),
      });
      expect(setPayment(pay({ cash: 5000 }), 'pix', null, 4500)).toEqual({
        ok: true,
        payments: pay({ pix: 4500 }),
      });
      // O cliente deu uma nota de 50 no lugar do cartão, ou só 20 em dinheiro.
      expect(setPayment(pay({ debit: 4500 }), 'cash', 5000, 4500)).toEqual({
        ok: true,
        payments: pay({ cash: 5000 }),
      });
      expect(setPayment(pay({ debit: 4500 }), 'cash', 2000, 4500)).toEqual({
        ok: true,
        payments: pay({ debit: 2500, cash: 2000 }),
      });
    });

    it('duas formas: corrigir uma acerta a outra; o dinheiro que deu troco não muda', () => {
      const both = pay({ pix: 1000, cash: 1000 });
      expect(setPayment(both, 'pix', 1500, 2000)).toEqual({
        ok: true,
        payments: pay({ pix: 1500, cash: 500 }),
      });
      expect(setPayment(both, 'pix', 500, 2000)).toEqual({
        ok: true,
        payments: pay({ pix: 500, cash: 1500 }),
      });
      expect(setPayment(both, 'pix', 2000, 2000)).toEqual({
        ok: true,
        payments: pay({ pix: 2000 }),
      });
      expect(setPayment(both, 'pix', 2500, 2000)).toEqual({
        ok: false,
        error: 'Pix e cartão não têm troco: aqui, no máximo R$\u00a020,00.',
      });
      expect(setPayment(pay({ pix: 1000, cash: 5000 }), 'pix', 1500, 3000)).toEqual({
        ok: true,
        payments: pay({ pix: 1500, cash: 5000 }),
      });
      // Em dinheiro, foi só R$ 5,00: o resto é no Pix. R$ 20,00 é a nota do cliente.
      expect(setPayment(both, 'cash', 500, 2000)).toEqual({
        ok: true,
        payments: pay({ pix: 1500, cash: 500 }),
      });
      expect(setPayment(both, 'cash', 2000, 2000)).toEqual({
        ok: true,
        payments: pay({ pix: 1000, cash: 2000 }),
      });
    });

    it('com mais formas, diz como trocar', () => {
      const text = 'Já está tudo pago. Para trocar uma forma, tecle 0 e a tecla dela.';
      const both = pay({ pix: 1000, debit: 1000 });
      expect(setPayment(both, 'cash', null, 2000)).toEqual({ ok: false, error: text });
      expect(setPayment(pay({ pix: 500, debit: 500, cash: 1000 }), 'pix', 900, 2000)).toEqual({
        ok: false,
        error: text,
      });
    });
  });

  it('se o total caiu e o Pix ou o cartão passou, a tecla em branco acerta', () => {
    const payments = [
      { method: 'pix' as const, amountCents: 1000 },
      { method: 'debit' as const, amountCents: 1400 },
    ];
    expect(setPayment(payments, 'debit', null, 2000)).toEqual({
      ok: true,
      payments: [
        { method: 'pix', amountCents: 1000 },
        { method: 'debit', amountCents: 1000 },
      ],
    });
    // Só o Pix já passa do total: a outra forma sai.
    expect(setPayment(payments, 'debit', null, 900)).toEqual({
      ok: true,
      payments: [{ method: 'pix', amountCents: 1000 }],
    });
    expect(setPayment(payments, 'cash', null, 2000)).toMatchObject({ ok: false });
  });
});

describe('venda pendente', () => {
  const request: SaleRequest = {
    clientId: '5e0c9a1e-0000-4000-8000-000000000001',
    lines: [{ productId: 1, code: 'PAO', packs: 2, unitPriceCents: 75 }],
    payments: [{ method: 'cash', amountCents: 200 }],
  };

  function trackingStore(storage = memoryStorage()): PendingStore & { saved: () => boolean } {
    const store = storagePendingStore(storage);
    return { ...store, saved: () => store.load() !== null };
  }

  it('queda antes da resposta: reenvia o mesmo pedido até gravar, e só então esquece', async () => {
    const store = trackingStore();
    const sent: SaleRequest[] = [];
    let calls = 0;
    const retries: number[] = [];
    const outcome = await submitSale(request, {
      store,
      wait: () => Promise.resolve(),
      onRetry: (attempt) => {
        retries.push(attempt);
        expect(store.saved()).toBe(true);
      },
      send: (sale) => {
        sent.push(sale);
        calls += 1;
        if (calls === 1) return Promise.reject(new ApiError(0, 'NETWORK', 'Sem conexão'));
        if (calls === 2) return Promise.reject(new ApiError(503, 'MAINTENANCE', 'Manutenção'));
        return Promise.resolve({ saleId: 7 });
      },
    });
    expect(outcome).toEqual({ kind: 'done', result: { saleId: 7 } });
    expect(retries).toEqual([1, 2]);
    expect(sent.map((sale) => sale.clientId)).toEqual([
      request.clientId,
      request.clientId,
      request.clientId,
    ]);
    expect(store.saved()).toBe(false);
  });

  it('recusa do servidor é definitiva: não tenta de novo e não fica pendente', async () => {
    const store = trackingStore();
    const outcome = await submitSale(request, {
      store,
      wait: () => Promise.reject(new Error('não devia esperar')),
      send: () => Promise.reject(new ApiError(409, 'SALE_PRICE_CHANGED', 'O preço mudou.')),
    });
    expect(outcome.kind).toBe('refused');
    expect(store.saved()).toBe(false);
    expect(isRetryable(new ApiError(400, 'VALIDATION', 'x'))).toBe(false);
    expect(isRetryable(new ApiError(500, 'INTERNAL', 'x'))).toBe(true);
    expect(isRetryable(new TypeError('x'))).toBe(true);
  });

  it('app fechado com venda pendente: ao abrir, a pendente continua lá para reenviar', () => {
    const storage = memoryStorage();
    storagePendingStore(storage).save(request);
    // O app foi fechado; ao abrir, uma tela nova lê do mesmo armazenamento.
    expect(storagePendingStore(storage).load()).toEqual(request);
    storage.setItem('pdv.vendaPendente', '{quebrado');
    expect(storagePendingStore(storage).load()).toBeNull();
  });

  it('identificador novo: UUID v4, sem precisar de HTTPS', () => {
    const id = newClientId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newClientId()).not.toBe(id);
    expect(newClientId((bytes) => bytes.fill(0))).toBe('00000000-0000-4000-8000-000000000000');
  });
});

describe('busca (F2) com o código lido', () => {
  const catalog = new CatalogIndex();
  catalog.apply({
    products: [COCA, PAO],
    cursor: '2026-12-20T10:00:00.000Z',
    full: true,
    promotions: [],
  });

  it('o código do fardo lido na busca entra como fardo, com o preço do fardo', () => {
    expect(lineFromSearch(catalog, '17894900011514', COCA)).toEqual({
      line: lineFromMatch({ product: COCA, code: PACK_CODE }),
      packs: 1,
    });
    expect(lineFromSearch(catalog, ' 2*17894900011514 ', COCA)).toMatchObject({
      line: { factorMilli: 12_000, unitPriceCents: 6500 },
      packs: 2,
    });
  });

  it('pelo nome, ou com o código de outro produto, uma unidade sem código', () => {
    expect(lineFromSearch(catalog, 'coca lata', COCA)).toEqual({
      line: lineFromProduct(COCA),
      packs: 1,
    });
    expect(lineFromSearch(catalog, 'PAO', COCA)).toEqual({ line: lineFromProduct(COCA), packs: 1 });
  });
});

describe('carrinho guardado com defeito', () => {
  it('linhas inválidas saem ao carregar, em vez de travar a tela', () => {
    const storage = memoryStorage();
    const good = { ...lineFromProduct(PAO), packs: 2 };
    storage.setItem(
      'pdv.carrinho',
      JSON.stringify([
        good,
        { ...good, unitPriceCents: 333.33 },
        { ...good, packs: 0 },
        { productId: 'x' },
        null,
      ]),
    );
    expect(loadCart(storage)).toEqual([good]);
  });
});

describe('venda pendente: data, saída e carrinho', () => {
  const request: SaleRequest = {
    clientId: '5e0c9a1e-0000-4000-8000-000000000002',
    lines: [{ productId: 2, code: 'PAO', packs: 4, unitPriceCents: 75 }],
    payments: [{ method: 'cash', amountCents: 300 }],
    expectedTotalCents: 300,
  };

  it('guarda quando e em que caixa foi finalizada; o reenvio não muda isso', () => {
    const storage = memoryStorage();
    let now = new Date('2026-12-18T21:00:00.000Z');
    const store = storagePendingStore(storage, PENDING_SALE_KEY, () => now);
    store.save(request, '2026-12-18');
    now = new Date('2026-12-19T13:00:00.000Z');
    store.save(request, '2026-12-19');
    expect(store.meta()).toEqual({
      savedAt: '2026-12-18T21:00:00.000Z',
      businessDate: '2026-12-18',
    });
    // O pedido que vai ao servidor não leva os campos de controle.
    expect(store.load()).toEqual(request);
  });

  it('pendente de outro dia de caixa, sem data ou com o caixa fechado: pergunta antes', () => {
    const meta = { savedAt: '2026-12-18T21:00:00.000Z', businessDate: '2026-12-18' };
    expect(pendingNeedsQuestion(meta, '2026-12-18')).toBe(false);
    expect(pendingNeedsQuestion(meta, '2026-12-19')).toBe(true);
    expect(pendingNeedsQuestion(meta, null)).toBe(true);
    expect(pendingNeedsQuestion({ savedAt: null, businessDate: null }, '2026-12-18')).toBe(true);
  });

  it('erro do servidor que se repete: para de tentar sozinho, e a pendente fica', async () => {
    const store = storagePendingStore(memoryStorage());
    let calls = 0;
    const outcome = await submitSale(request, {
      store,
      wait: () => Promise.resolve(),
      maxServerErrors: 3,
      send: () => {
        calls += 1;
        // Trava de segurança do teste: sem limite, o envio tentaria para sempre.
        if (calls > 10) return Promise.reject(new ApiError(400, 'TESTE_DESISTIU', 'sem limite'));
        return Promise.reject(new ApiError(500, 'INTERNAL', 'Erro interno do servidor.'));
      },
    });
    expect(outcome).toMatchObject({ kind: 'stuck', error: { code: 'INTERNAL' } });
    expect(calls).toBe(3);
    expect(store.load()).toEqual(request);
  });

  it('sem conexão ou em manutenção, continua tentando: o servidor não respondeu', async () => {
    let calls = 0;
    const outcome = await submitSale(request, {
      store: storagePendingStore(memoryStorage()),
      wait: () => Promise.resolve(),
      maxServerErrors: 2,
      send: () => {
        calls += 1;
        if (calls <= 4) {
          return Promise.reject(
            calls % 2 === 0
              ? new ApiError(503, 'MAINTENANCE', 'Manutenção')
              : new ApiError(0, 'NETWORK', 'Sem conexão'),
          );
        }
        return Promise.resolve({ saleId: 9 });
      },
    });
    expect(outcome).toEqual({ kind: 'done', result: { saleId: 9 } });
  });

  it('guardar para conferir: sai da fila automática e fica na lista até alguém descartar', () => {
    const storage = memoryStorage();
    const store = storagePendingStore(
      storage,
      PENDING_SALE_KEY,
      () => new Date('2026-12-18T21:00:00.000Z'),
    );
    store.save(request, '2026-12-18');
    store.setAside();
    expect(store.load()).toBeNull();
    expect(storagePendingStore(storage).setAsideList()).toMatchObject([
      { request, savedAt: '2026-12-18T21:00:00.000Z', businessDate: '2026-12-18' },
    ]);
    store.dropSetAside(request.clientId);
    expect(store.setAsideList()).toEqual([]);
  });

  it('venda gravada: o carrinho sai do armazenamento no mesmo passo que a pendente', async () => {
    const storage = memoryStorage();
    saveCart(storage, [{ ...lineFromProduct(PAO), packs: 4 }]);
    // A tela pode já ter saído (F12, outro menu): quem apaga o carrinho é o próprio envio.
    await submitSale(request, {
      store: storagePendingStore(storage),
      wait: () => Promise.resolve(),
      send: () => Promise.resolve({ saleId: 10 }),
      afterDone: () => {
        saveCart(storage, []);
      },
    });
    expect(loadCart(storage)).toEqual([]);
    expect(storagePendingStore(storage).load()).toBeNull();
  });

  it('com venda pendente, a troca rápida (F12) não abre', () => {
    const storage = memoryStorage();
    expect(canQuickSwitch(storage)).toBe(true);
    storagePendingStore(storage).save(request, '2026-12-18');
    expect(canQuickSwitch(storage)).toBe(false);
  });
});

describe('"Limpar a venda?" pelo teclado', () => {
  it('o Enter (inclusive o do leitor) não limpa: só a tecla S; Esc volta', () => {
    expect(clearDialogAction('Enter')).toBeNull();
    expect(clearDialogAction('s')).toBe('confirm');
    expect(clearDialogAction('S')).toBe('confirm');
    expect(clearDialogAction('Escape')).toBe('cancel');
    expect(clearDialogAction('7')).toBeNull();
  });
});

describe('comprovante com o troco', () => {
  it('o Enter vazio logo depois de finalizar não apaga o comprovante; depois de 1,5 s, apaga', () => {
    const shown = new Date('2026-12-20T15:00:00.000Z').getTime();
    expect(canDismissReceipt(shown, shown + 200)).toBe(false);
    expect(canDismissReceipt(shown, shown + 1499)).toBe(false);
    expect(canDismissReceipt(shown, shown + 1500)).toBe(true);
    expect(canDismissReceipt(null, shown)).toBe(true);
  });

  it('o produto do próximo cliente não leva o troco embora', () => {
    expect(receiptWasRead(null, 0)).toBe(true);
    expect(receiptWasRead(1000, 1000)).toBe(false);
    expect(receiptWasRead(1000, 5000)).toBe(true);
    const plain = (text: string): string => text.replaceAll('\u00a0', ' ');
    expect(plain(saleDoneText({ id: 12, changeCents: 1450 }))).toBe(
      'Venda nº 12 concluída. Troco R$ 14,50.',
    );
    expect(saleDoneText({ id: 12, changeCents: 0 })).toBe('Venda nº 12 concluída.');
    const paid = (method: 'cash' | 'pix', amountCents: number): number =>
      pendingChangeCents({
        clientId: 'venda-0001',
        lines: [{ productId: 1, code: null, packs: 1, unitPriceCents: 3550 }],
        payments: [{ method, amountCents }],
        expectedTotalCents: 3550,
      });
    expect([paid('cash', 5000), paid('pix', 3550)]).toEqual([1450, 0]);
  });
});

describe('painel de pagamento sem troco enganoso', () => {
  it('dinheiro quando duas formas sem troco já cobrem o total é recusado (voltaria inteiro)', () => {
    const paid = [
      { method: 'pix' as const, amountCents: 1000 },
      { method: 'debit' as const, amountCents: 2000 },
    ];
    expect(setPayment(paid, 'cash', 5000, 3000)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/já paga tudo/) as string,
    });
  });

  it('código lido no campo Valor + F6 não vira dinheiro de trilhões', () => {
    expect(setPayment([], 'cash', 789_123_456_789_000, 1000)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/troco/i) as string,
    });
    // Troco grande, mas possível, continua valendo.
    expect(setPayment([], 'cash', 20_000, 150)).toMatchObject({ ok: true });
  });

  it('o resumo explica Pix/cartão acima do total, em vez de mostrar um troco que não sai', () => {
    expect(paymentSummary(2000, [{ method: 'pix', amountCents: 2500 }])).toEqual({
      kind: 'non-cash-exceeds',
      cents: 500,
    });
    expect(paymentSummary(2000, [{ method: 'cash', amountCents: 5000 }])).toEqual({
      kind: 'change',
      cents: 3000,
    });
    expect(paymentSummary(2000, [{ method: 'debit', amountCents: 500 }])).toEqual({
      kind: 'missing',
      cents: 1500,
    });
  });
});
