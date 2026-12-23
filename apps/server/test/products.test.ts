// Cadastro de produtos e categorias.
import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/audit/audit.ts';
import { listAudit } from '../src/audit/audit.ts';
import type { Database } from '../src/db/connection.ts';
import { createCategory, listCategories, updateCategory } from '../src/products/categories.ts';
import {
  createProduct,
  findProductByCode,
  getProduct,
  listPriceHistory,
  suggestInternalCode,
  updateProduct,
  type ProductInput,
} from '../src/products/products.ts';
import { searchProducts } from '../src/products/search.ts';
import { createEntry } from '../src/stock/entries.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const ANA: Actor = { userId: null, name: 'Ana' };
const NOW = new Date('2026-12-20T12:00:00.000Z');
const LATER = new Date('2026-12-21T09:30:00.000Z');

// Códigos de barras com dígito verificador certo.
const COCA_UN = '7894900011517';
const COCA_FARDO = '17894900011514';
const UPC = '036000291452';
const EAN8 = '96385074';
const WRONG_DIGIT = '7894900011518';

function input(overrides: Partial<ProductInput> = {}): ProductInput {
  return {
    name: 'Coca-Cola Lata 350ml',
    categoryId: null,
    priceCents: 600,
    refCost: 35_000,
    minStockMilli: 12_000,
    tracksExpiry: false,
    expiryAlertDays: null,
    codes: [{ code: COCA_UN, factorMilli: 1000 }],
    ...overrides,
  };
}

function categoryId(db: Database, name: string): number {
  const found = listCategories(db).find((category) => category.name === name);
  if (!found) throw new Error(`sem categoria ${name}`);
  return found.id;
}

function auditOf(db: Database, action: string) {
  return listAudit(db).filter((entry) => entry.action === action);
}

describe('cadastro de produtos', () => {
  it('cria com vários códigos; o fardo sem preço próprio vale fator × unidade', () => {
    const { db } = freshAppDatabase();
    const product = createProduct(
      db,
      input({
        categoryId: categoryId(db, 'Refrigerantes e sucos'),
        codes: [
          { code: COCA_FARDO, factorMilli: 12_000, label: 'Fardo 12', ownPriceCents: 6500 },
          { code: COCA_UN, factorMilli: 1000 },
          { code: 'coca6', factorMilli: 6000, label: ' Pack  6 ' },
        ],
      }),
      ANA,
      NOW,
    );

    expect(product).toMatchObject({
      name: 'Coca-Cola Lata 350ml',
      categoryName: 'Refrigerantes e sucos',
      priceCents: 600,
      refCost: 35_000,
      active: true,
      unit: 'UN',
    });
    expect(product.codes).toEqual([
      {
        code: COCA_UN,
        kind: 'barcode',
        factorMilli: 1000,
        label: null,
        ownPriceCents: null,
        priceCents: 600,
      },
      {
        code: 'COCA6',
        kind: 'internal',
        factorMilli: 6000,
        label: 'Pack 6',
        ownPriceCents: null,
        priceCents: 3600,
      },
      {
        code: COCA_FARDO,
        kind: 'barcode',
        factorMilli: 12_000,
        label: 'Fardo 12',
        ownPriceCents: 6500,
        priceCents: 6500,
      },
    ]);
    expect(getProduct(db, product.id)).toEqual(product);
  });

  it('o preço inicial, o custo e o preço do fardo entram no histórico e na auditoria', () => {
    const { db } = freshAppDatabase();
    const product = createProduct(
      db,
      input({
        codes: [{ code: COCA_FARDO, factorMilli: 12_000, ownPriceCents: 6500 }],
      }),
      ANA,
      NOW,
    );
    expect(listPriceHistory(db, product.id)).toEqual([
      expect.objectContaining({
        field: 'pack_price',
        code: COCA_FARDO,
        oldValue: null,
        newValue: 6500,
      }),
      expect.objectContaining({ field: 'cost', code: null, oldValue: null, newValue: 35_000 }),
      expect.objectContaining({
        field: 'price',
        code: null,
        oldValue: null,
        newValue: 600,
        actor: 'Ana',
      }),
    ]);
    const created = auditOf(db, 'product_created');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      actor: 'Ana',
      entity: 'product',
      entityId: String(product.id),
      details: { name: 'Coca-Cola Lata 350ml', priceCents: 600 },
    });
  });

  it('código repetido é recusado, mesmo de produto desativado', () => {
    const { db } = freshAppDatabase();
    const coca = createProduct(db, input(), ANA, NOW);
    updateProduct(db, coca.id, { ...input(), active: false }, ANA, LATER);

    expect(() => createProduct(db, input({ name: 'Outro' }), ANA, NOW)).toThrow(
      expect.objectContaining({
        code: 'CODE_TAKEN',
        status: 409,
        message: `O código ${COCA_UN} já é do produto "Coca-Cola Lata 350ml" (fora de linha).`,
      }),
    );
    expect(() =>
      createProduct(
        db,
        input({
          name: 'Repetido',
          codes: [
            { code: UPC, factorMilli: 1000 },
            { code: UPC, factorMilli: 6000 },
          ],
        }),
        ANA,
        NOW,
      ),
    ).toThrow(expect.objectContaining({ code: 'CODE_DUPLICATED' }));
  });

  it('código interno livre: guardado em maiúsculas e sem acento, achado como foi digitado', () => {
    const { db } = freshAppDatabase();
    const pao = createProduct(
      db,
      input({ name: 'Pão Francês', priceCents: 75, codes: [{ code: 'pão', factorMilli: 1000 }] }),
      ANA,
      NOW,
    );
    expect(pao.codes[0]).toMatchObject({ code: 'PAO', kind: 'internal' });
    expect(findProductByCode(db, ' Pão ')?.product.id).toBe(pao.id);
    expect(findProductByCode(db, 'PAO')?.code).toMatchObject({ code: 'PAO', priceCents: 75 });
    expect(findProductByCode(db, 'nada')).toBeNull();
    expect(findProductByCode(db, '***')).toBeNull();
  });

  it('código de barras fora do padrão só entra com a confirmação', () => {
    const { db } = freshAppDatabase();
    const withWarning = input({ codes: [{ code: WRONG_DIGIT, factorMilli: 1000 }] });

    let error: unknown;
    try {
      createProduct(db, withWarning, ANA, NOW);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      code: 'CODE_NEEDS_CONFIRMATION',
      status: 409,
      details: { codes: [{ code: WRONG_DIGIT }] },
    });
    expect((error as Error).message).toContain('dígito verificador');
    expect(searchProducts(db).total).toBe(0);

    const product = createProduct(db, { ...withWarning, confirmedCodes: [WRONG_DIGIT] }, ANA, NOW);
    expect(product.codes[0]?.code).toBe(WRONG_DIGIT);
    expect(auditOf(db, 'product_created')[0]?.details).toMatchObject({
      acceptedWarnings: [{ code: WRONG_DIGIT }],
    });

    // Já confirmado quando entrou: mudar o preço não pede de novo.
    const updated = updateProduct(db, product.id, { ...withWarning, priceCents: 650 }, ANA, LATER);
    expect(updated.priceCents).toBe(650);
  });

  it('mudança de preço e custo fica no histórico e na auditoria', () => {
    const { db } = freshAppDatabase();
    const product = createProduct(db, input(), ANA, NOW);
    const bia: Actor = { userId: null, name: 'Bia' };

    const updated = updateProduct(
      db,
      product.id,
      input({ priceCents: 650, refCost: 36_250 }),
      bia,
      LATER,
    );
    expect(updated).toMatchObject({
      priceCents: 650,
      refCost: 36_250,
      updatedAt: LATER.toISOString(),
    });

    const history = listPriceHistory(db, product.id);
    expect(history.slice(0, 2)).toEqual([
      expect.objectContaining({
        field: 'cost',
        oldValue: 35_000,
        newValue: 36_250,
        actor: 'Bia',
        at: LATER.toISOString(),
      }),
      expect.objectContaining({ field: 'price', oldValue: 600, newValue: 650, actor: 'Bia' }),
    ]);
    const updates = auditOf(db, 'product_updated');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      actor: 'Bia',
      details: {
        changes: { priceCents: { from: 600, to: 650 }, refCost: { from: 35_000, to: 36_250 } },
      },
    });
  });

  it('salvar sem mudar nada não grava histórico nem auditoria', () => {
    const { db } = freshAppDatabase();
    const product = createProduct(db, input(), ANA, NOW);
    const before = listPriceHistory(db, product.id).length;
    expect(
      updateProduct(db, product.id, input({ name: ' Coca-Cola  Lata 350ml ' }), ANA, LATER),
    ).toEqual(product);
    expect(listPriceHistory(db, product.id)).toHaveLength(before);
    expect(auditOf(db, 'product_updated')).toEqual([]);
  });

  it('códigos entram, saem e mudam; o preço do fardo fica no histórico; código retirado fica livre', () => {
    const { db } = freshAppDatabase();
    const product = createProduct(
      db,
      input({
        codes: [
          { code: COCA_UN, factorMilli: 1000 },
          { code: COCA_FARDO, factorMilli: 12_000, ownPriceCents: 6500 },
        ],
      }),
      ANA,
      NOW,
    );

    const updated = updateProduct(
      db,
      product.id,
      input({
        codes: [
          { code: COCA_FARDO, factorMilli: 12_000, ownPriceCents: 6800 },
          { code: EAN8, factorMilli: 6000, ownPriceCents: 3400 },
        ],
      }),
      ANA,
      LATER,
    );
    expect(updated.codes.map((code) => code.code)).toEqual([EAN8, COCA_FARDO]);
    const packHistory = listPriceHistory(db, product.id).filter(
      (row) => row.field === 'pack_price',
    );
    expect(packHistory.slice(0, 2)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: COCA_FARDO, oldValue: 6500, newValue: 6800 }),
        expect.objectContaining({ code: EAN8, oldValue: null, newValue: 3400 }),
      ]),
    );
    expect(auditOf(db, 'product_updated')[0]?.details).toMatchObject({
      codesAdded: [{ code: EAN8 }],
      codesRemoved: [{ code: COCA_UN }],
      codesChanged: [{ from: { ownPriceCents: 6500 }, to: { ownPriceCents: 6800 } }],
    });

    // O código retirado pode ir para outro produto.
    const other = createProduct(db, input({ name: 'Coca-Cola Lata (nova)' }), ANA, LATER);
    expect(other.codes[0]?.code).toBe(COCA_UN);

    // Retirar um fardo com preço próprio também fica no histórico.
    updateProduct(db, product.id, input({ codes: [] }), ANA, LATER);
    expect(listPriceHistory(db, product.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: 'pack_price',
          code: COCA_FARDO,
          oldValue: 6800,
          newValue: null,
        }),
      ]),
    );
  });

  it('recusa valores fora das regras', () => {
    const { db } = freshAppDatabase();
    const cases: [Partial<ProductInput>, string][] = [
      [{ name: '   ' }, 'PRODUCT_NAME_INVALID'],
      [{ name: 'x'.repeat(81) }, 'PRODUCT_NAME_INVALID'],
      [{ priceCents: 0 }, 'PRICE_INVALID'],
      [{ priceCents: 10_000_001 }, 'PRICE_INVALID'],
      [{ priceCents: 1.5 }, 'PRICE_INVALID'],
      [{ refCost: -1 }, 'COST_INVALID'],
      [{ minStockMilli: 1500 }, 'MIN_STOCK_INVALID'],
      [{ tracksExpiry: true, expiryAlertDays: 0 }, 'EXPIRY_ALERT_INVALID'],
      [{ codes: [{ code: 'PAO*', factorMilli: 1000 }] }, 'CODE_INVALID'],
      [{ codes: [{ code: 'PAO', factorMilli: 1500 }] }, 'PACK_FACTOR_INVALID'],
      [{ codes: [{ code: 'PAO', factorMilli: 0 }] }, 'PACK_FACTOR_INVALID'],
      [{ codes: [{ code: 'PAO', factorMilli: 1000, ownPriceCents: 100 }] }, 'PACK_PRICE_INVALID'],
      [{ codes: [{ code: 'PAO', factorMilli: 6000, ownPriceCents: 0 }] }, 'PACK_PRICE_INVALID'],
      [
        { codes: [{ code: 'PAO', factorMilli: 6000, label: 'x'.repeat(31) }] },
        'PACK_LABEL_INVALID',
      ],
      [
        {
          codes: Array.from({ length: 21 }, (_, i) => ({
            code: `C${String(i)}`,
            factorMilli: 1000,
          })),
        },
        'TOO_MANY_CODES',
      ],
      [{ categoryId: 9999 }, 'CATEGORY_NOT_FOUND'],
    ];
    for (const [overrides, code] of cases) {
      expect(() => createProduct(db, input(overrides), ANA, NOW), code).toThrow(
        expect.objectContaining({ code }),
      );
    }
    expect(searchProducts(db, { status: 'all' }).total).toBe(0);
  });

  it('sem controle de validade, o alerta próprio fica vazio', () => {
    const { db } = freshAppDatabase();
    const product = createProduct(
      db,
      input({ tracksExpiry: false, expiryAlertDays: 15 }),
      ANA,
      NOW,
    );
    expect(product.expiryAlertDays).toBeNull();
    const updated = updateProduct(
      db,
      product.id,
      input({ tracksExpiry: true, expiryAlertDays: 15 }),
      ANA,
      NOW,
    );
    expect(updated).toMatchObject({ tracksExpiry: true, expiryAlertDays: 15 });
  });

  it('categoria desativada não recebe produto novo, mas quem já estava nela continua', () => {
    const { db } = freshAppDatabase();
    const cigarros = categoryId(db, 'Cigarros');
    const product = createProduct(db, input({ categoryId: cigarros }), ANA, NOW);
    updateCategory(db, cigarros, { active: false }, ANA, NOW);

    expect(() =>
      createProduct(db, input({ name: 'Outro', categoryId: cigarros, codes: [] }), ANA, NOW),
    ).toThrow(expect.objectContaining({ code: 'CATEGORY_INACTIVE' }));
    const updated = updateProduct(
      db,
      product.id,
      input({ categoryId: cigarros, priceCents: 700 }),
      ANA,
      NOW,
    );
    expect(updated).toMatchObject({ categoryId: cigarros, categoryActive: false, priceCents: 700 });
  });

  it('produto inexistente', () => {
    const { db } = freshAppDatabase();
    expect(getProduct(db, 42)).toBeNull();
    expect(() => updateProduct(db, 42, input(), ANA, NOW)).toThrow(
      expect.objectContaining({ code: 'PRODUCT_NOT_FOUND', status: 404 }),
    );
    expect(() => listPriceHistory(db, 42)).toThrow(
      expect.objectContaining({ code: 'PRODUCT_NOT_FOUND' }),
    );
  });

  it('sugere um código interno livre a partir do nome', () => {
    const { db } = freshAppDatabase();
    expect(suggestInternalCode(db, 'Pão Francês')).toBe('PAO');
    createProduct(
      db,
      input({ name: 'Pão Francês', codes: [{ code: 'PAO', factorMilli: 1000 }] }),
      ANA,
      NOW,
    );
    expect(suggestInternalCode(db, 'pão de queijo')).toBe('PAO2');
    expect(suggestInternalCode(db, 'Salgado assado')).toBe('SALGAD');
    expect(suggestInternalCode(db, '350ml água')).toBe('350ML');
    expect(suggestInternalCode(db, '!!!')).toBe('P');
  });
});

describe('duas telas no mesmo produto', () => {
  it('a tela aberta antes não desfaz o que mudou depois', () => {
    const { db } = freshAppDatabase();
    const opened = createProduct(db, input(), ANA, NOW);
    // Em outro computador, o preço muda; na entrada de mercadoria, o custo.
    updateProduct(
      db,
      opened.id,
      input({ priceCents: 800, openedAt: opened.updatedAt }),
      ANA,
      LATER,
    );
    createEntry(
      db,
      {
        note: null,
        lines: [
          {
            productId: opened.id,
            packCode: COCA_UN,
            packs: 10,
            totalCostCents: 4000,
            expiryDate: null,
          },
        ],
      },
      ANA,
      new Date(LATER.getTime() + 60_000),
    );
    const now = getProduct(db, opened.id);
    expect(now).toMatchObject({ priceCents: 800, refCost: 40_000 });

    // A tela de antes só queria corrigir o nome.
    const stale = input({ name: 'Coca-Cola Lata', openedAt: opened.updatedAt });
    expect(() => updateProduct(db, opened.id, stale, ANA, LATER)).toThrow(
      expect.objectContaining({ code: 'PRODUCT_CHANGED', status: 409, details: { product: now } }),
    );
    expect(getProduct(db, opened.id)).toEqual(now);
    // Com o que está valendo agora, salva.
    const merged = input({
      name: 'Coca-Cola Lata',
      priceCents: 800,
      refCost: 40_000,
      openedAt: now?.updatedAt,
    });
    expect(updateProduct(db, opened.id, merged, ANA, LATER)).toMatchObject({
      name: 'Coca-Cola Lata',
      priceCents: 800,
    });
  });

  it('cadastro com a resposta perdida não fica em dobro', () => {
    const { db } = freshAppDatabase();
    const bread = input({ name: 'Pão de Forma', codes: [], clientId: 'cadastro-0001' });
    const first = createProduct(db, bread, ANA, NOW);
    expect(createProduct(db, bread, ANA, LATER)).toEqual(first);
    // A pessoa corrigiu o preço antes de tentar de novo: é o mesmo produto, com o preço novo.
    const again = createProduct(db, { ...bread, priceCents: 750 }, ANA, LATER);
    expect(again).toMatchObject({ id: first.id, priceCents: 750 });
    // Alguém já mexeu nele: a tentativa atrasada não desfaz.
    expect(createProduct(db, bread, ANA, LATER)).toMatchObject({ id: first.id, priceCents: 750 });
    expect(searchProducts(db, { q: 'pao de forma' }).total).toBe(1);
    expect(auditOf(db, 'product_created')).toHaveLength(1);
    // Sem identificador (ou com outro), é outro cadastro.
    createProduct(db, { ...bread, clientId: 'cadastro-0002' }, ANA, LATER);
    createProduct(db, { ...bread, clientId: undefined }, ANA, LATER);
    expect(searchProducts(db, { q: 'pao de forma' }).total).toBe(3);
  });
});

describe('categorias', () => {
  it('cria, renomeia e desativa, com auditoria; nome único sem acento nem maiúsculas', () => {
    const { db } = freshAppDatabase();
    const sorvetes = createCategory(db, { name: '  Sorvetes ' }, ANA, NOW);
    expect(sorvetes).toMatchObject({ name: 'Sorvetes', active: true, productCount: 0 });

    expect(() => createCategory(db, { name: 'AGUA' }, ANA, NOW)).toThrow(
      expect.objectContaining({
        code: 'CATEGORY_NAME_TAKEN',
        message: 'Já existe a categoria "Água".',
      }),
    );
    expect(() => createCategory(db, { name: ' ' }, ANA, NOW)).toThrow(
      expect.objectContaining({ code: 'CATEGORY_NAME_INVALID' }),
    );

    const renamed = updateCategory(db, sorvetes.id, { name: 'Sorvetes e picolés' }, ANA, LATER);
    expect(renamed.name).toBe('Sorvetes e picolés');
    // Trocar só maiúsculas do próprio nome é permitido.
    expect(updateCategory(db, sorvetes.id, { name: 'SORVETES E PICOLÉS' }, ANA, LATER).name).toBe(
      'SORVETES E PICOLÉS',
    );
    expect(updateCategory(db, sorvetes.id, { active: false }, ANA, LATER).active).toBe(false);

    expect(auditOf(db, 'category_created')).toHaveLength(1);
    expect(auditOf(db, 'category_updated')).toHaveLength(3);
    expect(() => updateCategory(db, 9999, { active: false }, ANA, NOW)).toThrow(
      expect.objectContaining({ code: 'CATEGORY_NOT_FOUND' }),
    );
  });

  it('lista em ordem alfabética sem acento, com a contagem de produtos', () => {
    const { db } = freshAppDatabase();
    createProduct(db, input({ categoryId: categoryId(db, 'Água') }), ANA, NOW);
    const names = listCategories(db).map((category) => category.name);
    expect(names.slice(0, 3)).toEqual(['Água', 'Bebidas', 'Cervejas']);
    expect(listCategories(db).find((category) => category.name === 'Água')?.productCount).toBe(1);
  });

  it('a contagem é a mesma da lista que o link abre', () => {
    const { db } = freshAppDatabase();
    const outros = categoryId(db, 'Outros');
    createProduct(db, input({ categoryId: outros }), ANA, NOW);
    createProduct(
      db,
      input({ name: 'Velho', codes: [], categoryId: outros, active: false }),
      ANA,
      NOW,
    );
    const shown = listCategories(db).find((category) => category.id === outros)?.productCount;
    expect(shown).toBe(searchProducts(db, { categoryId: outros }).total);
    expect(shown).toBe(1);
  });
});

describe('busca de produtos', () => {
  function seed(db: Database): Record<string, number> {
    const doces = categoryId(db, 'Doces e chocolates');
    const make = (name: string, codes: string[], extra: Partial<ProductInput> = {}): number =>
      createProduct(
        db,
        input({ name, codes: codes.map((code) => ({ code, factorMilli: 1000 })), ...extra }),
        ANA,
        NOW,
      ).id;
    return {
      acucar: make('Açúcar Cristal União 1kg', ['ACUCAR'], {
        categoryId: categoryId(db, 'Mercearia'),
      }),
      coca: make('Coca-Cola Lata 350ml', [COCA_UN]),
      cocaZero: make('Coca-Cola Zero Lata 350ml', [UPC]),
      bombom: make('Bombom Sonho de Valsa', ['BOMBOM'], { categoryId: doces }),
      paoQueijo: make('Pão de Queijo', ['PQ'], { categoryId: doces }),
      velho: make('Chiclete 100% menta', ['CHICLE'], { active: false }),
    };
  }

  it('sem acento, sem maiúsculas e com as palavras em qualquer ordem', () => {
    const { db } = freshAppDatabase();
    const ids = seed(db);
    expect(searchProducts(db, { q: 'acucar' }).products.map((p) => p.id)).toEqual([ids.acucar]);
    expect(searchProducts(db, { q: 'LATA coca' }).products.map((p) => p.id)).toEqual([
      ids.coca,
      ids.cocaZero,
    ]);
    expect(searchProducts(db, { q: 'zero coca' }).products.map((p) => p.id)).toEqual([
      ids.cocaZero,
    ]);
    expect(searchProducts(db, { q: 'pao queijo' }).total).toBe(1);
    expect(searchProducts(db, { q: 'xyz' }).total).toBe(0);
  });

  it('o código inteiro acha o produto e vem primeiro', () => {
    const { db } = freshAppDatabase();
    const ids = seed(db);
    expect(searchProducts(db, { q: UPC }).products.map((p) => p.id)).toEqual([ids.cocaZero]);
    expect(searchProducts(db, { q: 'pq' }).products[0]?.id).toBe(ids.paoQueijo);
    // "bombom" é código e nome do mesmo produto: aparece uma vez só.
    expect(searchProducts(db, { q: 'bombom' }).products.map((p) => p.id)).toEqual([ids.bombom]);
    // Com os espaços da embalagem.
    const spaced = searchProducts(db, { q: ' 7 894900 011517 ' });
    expect(spaced.products.map((p) => p.id)).toEqual([ids.coca]);
  });

  it('filtra por categoria e situação; % e _ não são curinga', () => {
    const { db } = freshAppDatabase();
    const ids = seed(db);
    const doces = categoryId(db, 'Doces e chocolates');
    expect(searchProducts(db, { categoryId: doces }).products.map((p) => p.id)).toEqual([
      ids.bombom,
      ids.paoQueijo,
    ]);
    expect(searchProducts(db, { categoryId: 'none' }).total).toBe(2);
    expect(searchProducts(db).total).toBe(5);
    expect(searchProducts(db, { status: 'inactive' }).products.map((p) => p.id)).toEqual([
      ids.velho,
    ]);
    expect(searchProducts(db, { status: 'all' }).total).toBe(6);
    expect(searchProducts(db, { q: '%', status: 'all' }).products.map((p) => p.id)).toEqual([
      ids.velho,
    ]);
    expect(searchProducts(db, { q: '_', status: 'all' }).total).toBe(0);
  });

  it('pagina, com o total, e mostra margem e códigos', () => {
    const { db } = freshAppDatabase();
    seed(db);
    const first = searchProducts(db, { limit: 2 });
    const second = searchProducts(db, { limit: 2, offset: 2 });
    expect(first.total).toBe(5);
    expect(first.products).toHaveLength(2);
    expect(second.products[0]?.id).not.toBe(first.products[0]?.id);
    expect(first.products[0]).toMatchObject({
      name: 'Açúcar Cristal União 1kg',
      categoryName: 'Mercearia',
      priceCents: 600,
      marginBps: 4167,
      codes: [{ code: 'ACUCAR', kind: 'internal', factorMilli: 1000 }],
    });
  });
});
