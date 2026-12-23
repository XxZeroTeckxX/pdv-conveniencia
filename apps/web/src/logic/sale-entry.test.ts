// O campo da venda com erros de digitação: o que sobra nele, o que falta e o que não é código.
import { describe, expect, it } from 'vitest';
import { CatalogIndex, type CatalogProduct } from './catalog.ts';
import { lineFromSearch, readEntry, scannedText, splitQuantity } from './sale-entry.ts';
import {
  addPriceNews,
  changedPrices,
  lineFromMatch,
  lineFromProduct,
  priceNewsText,
  refreshLines,
  refusedLineProblem,
  requestItemsText,
  stockLabels,
  stockProblem,
} from './sale-state.ts';

const product = (id: number, name: string, code: string): CatalogProduct => ({
  id,
  name,
  active: true,
  priceCents: 600,
  codes: [
    {
      code,
      kind: /^\d+$/.test(code) ? 'barcode' : 'internal',
      factorMilli: 1000,
      label: null,
      priceCents: 600,
      ownPrice: false,
    },
  ],
});
const BEER = product(1, 'Cerveja Pilsen', '7890194101019');
const BREAD = product(2, 'Pão de Queijo', 'PAO');
const catalog = new CatalogIndex();
catalog.apply({ products: [BEER, BREAD], cursor: 'x', full: true, promotions: [] });
const typed = (text: string) => readEntry(text, catalog, true);
const scanned = (text: string) => readEntry(text, catalog, false);

describe('quantidade antes do código', () => {
  it('"3*" sozinho espera o produto, em vez de virar erro e sumir', () => {
    expect(typed('3*')).toEqual({ kind: 'quantity', packs: 3 });
    expect(typed(' 3 * ')).toEqual({ kind: 'quantity', packs: 3 });
    expect(scannedText(['', '3*'], '7890194101019')).toBe('3*7890194101019');
    expect(scannedText(['pao', 'gelo'], '7890194101019')).toBe('7890194101019');
  });

  it('quantidade fora do limite diz qual é o limite', () => {
    const message = 'A quantidade antes do * vai de 1 a 999.';
    expect(typed('1000*7890194101019')).toEqual({ kind: 'error', message });
    expect(typed('0*7890194101019')).toEqual({ kind: 'error', message });
    expect(typed('999*7890194101019')).toMatchObject({ kind: 'add', packs: 999 });
  });

  it('"3*gelo" no F2 vale 3: a quantidade digitada antes não se perde', () => {
    expect(splitQuantity('3*pao')).toEqual({ packs: 3, rest: 'pao', start: 2 });
    expect(lineFromSearch(catalog, '3*pao de', BREAD)).toMatchObject({
      packs: 3,
      line: { productId: 2, code: null },
    });
    expect(lineFromSearch(catalog, '3*', BREAD).packs).toBe(3);
  });
});

describe('o que se digita no campo', () => {
  it('o código com os espaços da embalagem vale', () => {
    expect(typed('7 890194 101019')).toMatchObject({ kind: 'add', match: { product: BEER } });
  });

  it('um pedaço de nome abre a busca, e não um produto novo', () => {
    expect(typed('queijo')).toEqual({ kind: 'search' });
    expect(typed('2*pao de')).toEqual({ kind: 'search' });
    expect(typed('pão')).toMatchObject({ kind: 'add', match: { product: BREAD } });
    expect(typed('pão doce')).toEqual({
      kind: 'error',
      message: 'Nenhum produto com “pão doce” no nome.',
    });
    // Código novo, com letras, que não é nome de nada: cadastro rápido, como antes.
    expect(typed('BALA1')).toMatchObject({ kind: 'register', code: 'BALA1' });
  });

  it('número curto é valor ou quantidade, e não código de produto novo', () => {
    expect(typed('50')).toEqual({ kind: 'error', message: 'Nenhum produto com o código 50.' });
    expect(typed('78912345')).toMatchObject({ kind: 'register', code: '78912345' });
  });

  it('a leitura do leitor não vira busca por nome', () => {
    expect(scanned('QUEIJO12')).toMatchObject({ kind: 'register' });
    expect(scanned('QUEIJO 12')).toMatchObject({ kind: 'error' });
  });

  it('o QR Code da embalagem diz o que fazer, em qualquer teclado', () => {
    for (const text of ['https://marca.com.br/p/1?l=2', 'httpsÇ;;marca.com.br;p;1:l=2']) {
      expect(scanned(text)).toEqual({
        kind: 'error',
        message: 'Era o QR Code da embalagem. Passe o código de barras.',
      });
    }
    // Outro código comprido aparece cortado.
    const long = scanned('(01)07891234567895(17)271231(10)LOTE9');
    expect(long).toMatchObject({ kind: 'error' });
    if (long.kind === 'error') expect(long.message).toContain('(01)07891234567895(17)271…');
  });

  it('o aviso do dígito errado vem junto com o código, antes de digitar o nome', () => {
    expect(scanned('7890194101018')).toMatchObject({
      kind: 'register',
      warning: expect.stringMatching(/dígito verificador/) as string,
    });
    expect(scanned('7894900011517')).toMatchObject({ kind: 'register', warning: null });
  });

  it('vazio não faz nada; asterisco solto não é entendido', () => {
    expect(typed('  ')).toEqual({ kind: 'empty' });
    expect(typed('3**')).toMatchObject({ kind: 'error' });
    expect(typed('*')).toMatchObject({ kind: 'error' });
  });
});

describe('produto que não pode ser vendido', () => {
  const lines = [
    { ...lineFromProduct(BEER), packs: 21 },
    { ...lineFromProduct(BREAD), packs: 1 },
  ];
  const refused = (code: string, message: string) => ({ code, message, details: { line: 1 } });

  it('diz qual é, sem "Linha 2", e o que fazer', () => {
    expect(
      refusedLineProblem(lines, refused('PRODUCT_INACTIVE', 'Linha 2: Pão está fora de linha.')),
    ).toEqual({
      key: '2-',
      label: 'Fora de linha',
      text: 'Pão está fora de linha. Tire o produto (Del) para continuar.',
    });
    expect(
      refusedLineProblem(
        lines,
        refused('SALE_CODE_INVALID', 'Linha 2: o código PAO não é mais de Pão.'),
      )?.text,
    ).toBe('O código PAO não é mais de Pão. Tire o produto (Del) e passe de novo.');
    expect(refusedLineProblem(lines, { code: 'X', message: 'Y', details: null })).toBeNull();
  });

  it('sem estoque suficiente, diz quanto há', () => {
    const short = (shortfallMilli: number, warning: 'no_stock' | 'expired_only' = 'no_stock') =>
      stockProblem(lines, [{ index: 0, shortfallMilli, warning }]);
    expect(short(1000)).toEqual({
      key: '1-',
      label: 'Só há 20',
      text:
        'Só há 20 de Cerveja Pilsen no estoque. ' +
        'Tire o produto (Del) e passe de novo só o que há.',
    });
    expect(short(21_000)?.label).toBe('Sem estoque');
    expect(short(21_000, 'expired_only')?.label).toBe('Só há vencido');
    expect(short(0)).toBeNull();
    // Parte dentro da validade, parte vencida.
    expect(short(16_000, 'expired_only')?.text).toMatch(/^Só há 5 de .* dentro da validade\./);
    // O mesmo produto em duas linhas: 15 pelo código, 10 pelo nome, 20 no estoque.
    const twice = [
      { ...lineFromProduct(BEER), code: BEER.codes[0]?.code ?? null, packs: 15 },
      { ...lineFromProduct(BEER), packs: 10 },
    ];
    expect(
      stockProblem(twice, [{ index: 1, shortfallMilli: 5000, warning: 'no_stock' }]),
    ).toMatchObject({ key: '1-', label: 'Só há 20' });
  });
});

describe('avisos que se perdiam', () => {
  it('preço mudado: uma vez por produto, e o aviso anterior continua', () => {
    // O mesmo produto pelo código e pelo nome, e outro.
    const lines = [
      { ...lineFromProduct(BEER), code: '7890194101019', packs: 1 },
      { ...lineFromProduct(BEER), packs: 1 },
      { ...lineFromProduct({ ...BEER, id: 9, name: 'Gelo' }), packs: 1 },
    ];
    const beer = changedPrices(lines, [
      { index: 0, unitPriceCents: 700 },
      { index: 1, unitPriceCents: 700 },
    ]);
    const news = addPriceNews(
      addPriceNews([], beer),
      changedPrices(lines, [{ index: 2, unitPriceCents: 1600 }]),
    );
    expect(priceNewsText(news, lines)?.replaceAll('\u00a0', ' ')).toBe(
      'O preço mudou: Cerveja Pilsen agora custa R$ 7,00; Gelo agora custa R$ 16,00.',
    );
    // Só do que ainda está na venda.
    expect(priceNewsText(news, lines.slice(2))).not.toContain('Cerveja');
    expect(priceNewsText(news, [])).toBeNull();
  });

  it('nome e preço mudados juntos: o aviso usa o nome que está na linha', () => {
    const line = { ...lineFromProduct(BEER), packs: 1 };
    const news = changedPrices([line], [{ index: 0, unitPriceCents: 700 }]);
    expect(priceNewsText(news, [line])).toContain('Cerveja Pilsen agora');
    expect(priceNewsText(news, [{ ...line, description: 'Cerveja 350ml' }])).toContain(
      'Cerveja 350ml agora',
    );
    expect(changedPrices([line], [{ index: 4, unitPriceCents: 700 }])).toEqual([]);
  });

  it('o cadastro consertado no meio da venda chega à linha', () => {
    const [unit] = BEER.codes;
    if (unit === undefined) throw new Error('sem código');
    const line = { ...lineFromMatch({ product: BEER, code: unit }), packs: 2 };
    const other = { ...lineFromProduct({ ...BEER, id: 9, name: 'Gelo' }), packs: 1 };
    const lines = [line, other];
    const now = new CatalogIndex();
    const pack = { ...unit, factorMilli: 12_000, label: null, priceCents: 4800 };
    now.apply({
      products: [{ ...BEER, codes: [pack] }],
      cursor: '2',
      full: true,
      promotions: [],
    });
    const next = refreshLines(lines, now);
    expect(next[0]).toEqual({
      ...line,
      description: 'Cerveja Pilsen (Fardo com 12)',
      factorMilli: 12_000,
    });
    expect(next[1]).toBe(other); // fora de linha: fica como estava
    expect(refreshLines(next, now)).toBe(next); // nada mudou: a mesma lista
  });

  it('o aviso de estoque diz quanto há, e não "Sem estoque"', () => {
    const [unit] = BEER.codes;
    const pack = {
      ...lineFromProduct(BEER),
      code: unit?.code ?? null,
      factorMilli: 12_000,
      packs: 1,
    };
    const labels = (shortfallMilli: number, warning: 'no_stock' | 'expired_only' | null) => [
      ...stockLabels([pack], [{ index: 0, shortfallMilli, warning }]).values(),
    ];
    expect(labels(6000, 'no_stock')).toEqual([{ text: 'Só há 6', expired: false }]);
    expect(labels(12_000, 'no_stock')).toEqual([{ text: 'Sem estoque', expired: false }]);
    expect(labels(12_000, 'expired_only')).toEqual([{ text: 'Confira a validade', expired: true }]);
    expect(labels(0, null)).toEqual([]);
  });

  it('venda para conferir mostra os produtos', () => {
    const lines = [
      { productId: 1, code: '7890194101019', packs: 2, unitPriceCents: 600 },
      { productId: 9, code: null, packs: 1, unitPriceCents: 100 },
    ];
    expect(requestItemsText(lines, catalog)).toBe('2 × Cerveja Pilsen, 1 × produto fora de linha');
    // Antes de os produtos carregarem, só a conta.
    expect(requestItemsText(lines, new CatalogIndex())).toBe('2 produtos');
  });
});
