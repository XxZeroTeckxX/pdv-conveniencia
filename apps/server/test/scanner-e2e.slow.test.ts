// O leitor de código de barras é um teclado: manda os números para onde o cursor estiver.
// Estes testes passam o leitor com o cursor em cada campo de cada tela e janela: nenhuma pode
// ficar em branco, nenhum campo pode ser estragado, e onde se esperam produtos
// (Vender, Entrada, Produtos) a leitura vale com o cursor em qualquer lugar.
import { type Locator, type Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { createCombo } from '../src/promotions/promotions.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { createEntry } from '../src/stock/entries.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, readBarcode, useEdge } from './helpers/edge.ts';

const PIN = '2580';
const UNIT = '7891000100103';
const PACK = '7891000100110';
/** Código que ninguém cadastrou: 13 números, o tamanho de quase todo produto de loja. */
const UNKNOWN = '7899876543211';
const OTHER = '7891000200209';

const edge = useEdge();

function fillStore(ctx: AuthApp): void {
  const db = ctx.database.current;
  const now = ctx.clock.time;
  const product = createProduct(
    db,
    {
      name: 'Biscoito Recheado 130g',
      categoryId: null,
      priceCents: 550,
      refCost: 30_000,
      minStockMilli: 0,
      tracksExpiry: true,
      expiryAlertDays: null,
      codes: [
        { code: UNIT, factorMilli: 1000 },
        { code: PACK, factorMilli: 12_000 },
      ],
    },
    SYSTEM_ACTOR,
    now,
  );
  createProduct(
    db,
    {
      name: 'Sabonete 85g',
      categoryId: null,
      priceCents: 325,
      refCost: 15_000,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes: [{ code: OTHER, factorMilli: 1000 }],
    },
    SYSTEM_ACTOR,
    now,
  );
  createEntry(
    db,
    {
      note: null,
      lines: [
        {
          productId: product.id,
          packCode: PACK,
          packs: 2,
          totalCostCents: 7200,
          expiryDate: '2027-06-30',
        },
      ],
    },
    SYSTEM_ACTOR,
    now,
  );
  createCombo(
    db,
    {
      name: 'Leve 2 biscoitos',
      priceCents: 1000,
      active: true,
      groups: [{ qtyMilli: 2000, productIds: [product.id] }],
    },
    SYSTEM_ACTOR,
    now,
  );
}

function openAndSell(ctx: AuthApp): void {
  const db = ctx.database.current;
  const now = ctx.clock.time;
  openCash(db, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, now);
  finalizeSale(
    db,
    {
      clientId: 'venda-de-teste-0001',
      lines: [{ productId: 1, code: UNIT, packs: 1, unitPriceCents: 550 }],
      payments: [{ method: 'cash', amountCents: 1000 }],
      expectedTotalCents: 550,
    },
    SYSTEM_ACTOR,
    now,
  );
}

interface Place {
  path: string;
  /** Cliques para chegar à janela, pelo nome do botão. */
  open?: string[];
}

/** Só com o caixa fechado: o campo do troco. */
const CLOSED_CASH: Place = { path: '/caixa' };

const PLACES: Place[] = [
  { path: '/caixa', open: ['Retirar dinheiro'] },
  { path: '/caixa', open: ['Colocar dinheiro'] },
  { path: '/caixa/fechar' },
  { path: '/vendas/1', open: ['Devolver itens'] },
  { path: '/vendas/1', open: ['Cancelar a venda'] },
  { path: '/produtos/novo' },
  { path: '/produtos/1' },
  { path: '/produtos/1', open: ['Dar baixa'] },
  { path: '/produtos/1', open: ['Corrigir quantidade'] },
  { path: '/produtos/categorias', open: ['Nova categoria'] },
  { path: '/combos/1' },
  { path: '/relatorios', open: ['Escolher datas'] },
  { path: '/ajustes/loja' },
  { path: '/ajustes/taxas' },
  { path: '/ajustes/backup' },
  { path: '/ajustes/usuarios', open: ['Novo usuário'] },
];

const FIELDS =
  'input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=time]), textarea';

async function goTo(page: Page, address: string, place: Place): Promise<void> {
  await page.goto(address + place.path);
  await page.getByRole('navigation', { name: 'Menu' }).waitFor();
  for (const name of place.open ?? []) {
    await page.getByRole('button', { name, exact: true }).first().click();
  }
}

/** Loja com produtos, caixa aberto e uma venda, já com o PIN digitado. */
async function openStore(): Promise<{ ctx: AuthApp; page: Page; address: string }> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  fillStore(ctx);
  openAndSell(ctx);
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage({ width: 1024, height: 768 });
  page.setDefaultTimeout(8_000);
  await enterWithPin(page, address, 'Loja', PIN);
  return { ctx, page, address };
}

/** O nome do campo, para dizer onde quebrou. */
async function nameOf(field: Locator): Promise<string> {
  const aria = await field.getAttribute('aria-label');
  if (aria !== null) return aria;
  const label = field.locator('xpath=ancestor::label');
  return (await label.count()) > 0 ? ((await label.first().textContent()) ?? '?') : '?';
}

/** O que há de errado na tela agora; `null` quando ela continua de pé. */
async function broken(page: Page): Promise<string | null> {
  if ((await page.getByRole('navigation', { name: 'Menu' }).count()) === 0) return 'em branco';
  return (await page.getByText('Algo deu errado nesta tela').count()) > 0 ? 'com erro' : null;
}

describe('leitor com o cursor em qualquer campo (Edge)', () => {
  it('nenhuma tela fica em branco nem campo estragado', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    fillStore(ctx);
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage({ width: 1024, height: 768 });
    page.setDefaultTimeout(8_000);
    const problems: string[] = [];
    let scanned = 0;
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      for (const place of [CLOSED_CASH, ...PLACES]) {
        if (place === PLACES[0]) openAndSell(ctx);
        await goTo(page, address, place);
        const scope =
          place.open !== undefined && (await page.getByRole('dialog').count()) > 0
            ? page.getByRole('dialog').locator(FIELDS)
            : page.locator('main').locator(FIELDS);
        await scope.first().waitFor();
        const total = await scope.count();
        for (let index = 0; index < total; index += 1) {
          const field = scope.nth(index);
          const label = await nameOf(field);
          const before = await field.inputValue();
          await field.focus();
          await readBarcode(page, UNKNOWN);
          scanned += 1;
          let problem = await broken(page);
          // (No cadastro do produto, a leitura acrescenta uma linha de código.)
          if (problem === null && (await scope.count()) < total) problem = 'mudou de tela';
          // O código entra na linha vazia do produto novo; todo o resto fica como estava.
          const expected = label === 'Código' && before === '' ? UNKNOWN : before;
          const after = problem === null ? await field.inputValue() : expected;
          if (after !== expected) problem = `ficou "${after}"`;
          if (problem === null) continue;
          problems.push(`${place.path} ${place.open?.join() ?? ''} [${label}]: ${problem}`);
          await goTo(page, address, place);
          await scope.first().waitFor();
        }
      }
      // Endereço com um dia que não existe: também deixava a tela em branco.
      await page.goto(`${address}/vendas?dia=2026-02-31&produto=`);
      await page.getByRole('button', { name: 'Procurar' }).waitFor();
      // Em Procurar venda, a leitura procura o produto, com o cursor em qualquer campo.
      await page.getByLabel('Dia').focus();
      await readBarcode(page, UNIT);
      await page.getByRole('region', { name: 'Vendas encontradas' }).waitFor();
      await expect.poll(() => page.getByLabel('Produto vendido').inputValue()).toBe(UNIT);
      expect(await page.getByLabel('Dia').inputValue()).toBe('');
      expect(problems).toEqual([]);
      expect(scanned).toBeGreaterThan(40);
    } finally {
      await page.close();
    }
  }, 180_000);

  it('na Entrada, a leitura vira produto com o cursor em qualquer lugar', async () => {
    const { page, address } = await openStore();
    try {
      await page.goto(`${address}/entrada`);
      await page.getByLabel('Código ou nome do produto').waitFor();
      const rows = page.locator('.entry-lines tbody tr');
      const values = (label: string) =>
        page
          .getByLabel(label, { exact: true })
          .evaluateAll((all) => all.map((item) => (item as unknown as { value: string }).value));
      await readBarcode(page, PACK);
      await expect.poll(() => rows.count()).toBe(1);
      await page.getByLabel('Quantidade').fill('24');
      await readBarcode(page, OTHER); // o cursor está na Quantidade
      await expect.poll(() => rows.count()).toBe(2);
      expect(await values('Quantidade')).toEqual(['24', '1']);
      await page.getByLabel('Validade').fill('15/08/2027');
      await readBarcode(page, UNIT);
      await expect.poll(() => rows.count()).toBe(3);
      expect(await values('Validade')).toEqual(['15/08/2027', '']);
      await page.getByLabel('Fornecedor ou nota (opcional)').click();
      await readBarcode(page, UNIT);
      await expect.poll(() => values('Quantidade')).toEqual(['24', '1', '2']);
      expect(await page.getByLabel('Fornecedor ou nota (opcional)').inputValue()).toBe('');
      await page.getByRole('heading', { name: 'Receber mercadoria' }).click();
      await readBarcode(page, UNIT);
      await expect.poll(() => values('Quantidade')).toEqual(['24', '1', '3']);
      // Um código sem cadastro não estraga a leitura seguinte.
      await readBarcode(page, UNKNOWN);
      await readBarcode(page, OTHER);
      await expect.poll(() => rows.count()).toBe(4);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('em Vender, a leitura não gruda, não paga e não vira nome', async () => {
    const { page, address } = await openStore();
    try {
      await page.goto(`${address}/venda`);
      const field = page.getByLabel('Código do produto');
      await field.waitFor();
      const rows = page.locator('.sale-cart tbody tr');
      await readBarcode(page, OTHER);
      await expect.poll(() => rows.count()).toBe(1);
      // Texto esquecido no campo.
      await page.keyboard.type('78902', { delay: 90 });
      await readBarcode(page, UNIT);
      await expect.poll(() => rows.count()).toBe(2);
      expect(await page.getByRole('dialog').count()).toBe(0);
      // Com a busca aberta e um pedaço de nome digitado.
      await page.keyboard.press('F2');
      await page.keyboard.type('sab', { delay: 90 });
      await readBarcode(page, PACK);
      await expect.poll(() => rows.count()).toBe(3);
      expect(await page.getByRole('dialog').count()).toBe(0);
      // Recebendo: o valor digitado fica como estava, e a tela diz o que fazer.
      await page.keyboard.press('F4');
      const received = page.getByLabel('Valor recebido');
      await received.waitFor();
      await page.keyboard.type('5', { delay: 90 });
      await readBarcode(page, OTHER);
      expect(await received.inputValue()).toBe('5');
      await page.getByText('Para pôr mais um produto').waitFor();
      await page.keyboard.press('Escape');
      expect(await rows.count()).toBe(3);
      // Cadastro rápido aberto: a leitura seguinte não vira nome do produto.
      await readBarcode(page, UNKNOWN);
      const name = page.getByRole('dialog').getByLabel('Nome');
      await name.waitFor();
      await page.keyboard.type('Bala', { delay: 90 });
      await readBarcode(page, OTHER);
      expect(await name.inputValue()).toBe('Bala');
      await page.getByText('1 produto lido esperando').waitFor();
      // Fechado o cadastro, o produto que esperava entra.
      await page.keyboard.press('Escape');
      await expect
        .poll(() => rows.filter({ hasText: 'Sabonete' }).locator('.money').first().textContent())
        .toBe('2');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('em Produtos vale com o cursor fora da busca; no combo não salva', async () => {
    const { page, address } = await openStore();
    try {
      await page.goto(`${address}/produtos`);
      await page.getByLabel('Categoria').focus();
      await readBarcode(page, OTHER);
      await page.getByRole('heading', { name: 'Sabonete 85g' }).waitFor();
      // Com o cursor no preço, o código novo entra na lista de códigos.
      await page.getByLabel('Preço de venda (R$)').focus();
      await readBarcode(page, UNKNOWN);
      const codes = page.getByLabel('Código', { exact: true });
      await expect.poll(() => codes.count()).toBe(2);
      expect(await codes.last().inputValue()).toBe(UNKNOWN);
      await page.goto(`${address}/combos/1`);
      const name = page.getByLabel('Nome');
      await name.waitFor();
      await name.focus();
      await readBarcode(page, UNIT);
      await page.waitForTimeout(300);
      expect(await name.inputValue()).toBe('Leve 2 biscoitos');
      expect(page.url()).toBe(`${address}/combos/1`);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('na tela do PIN, o leitor não gasta tentativas', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage({ width: 1024, height: 768 });
    page.setDefaultTimeout(8_000);
    try {
      await page.goto(address);
      await page.getByLabel('PIN de Loja', { exact: true }).waitFor();
      await readBarcode(page, UNKNOWN);
      await readBarcode(page, UNKNOWN);
      // Nem com uma pausa do leitor logo depois do 4º número.
      await page.waitForTimeout(1000);
      await readBarcode(page, UNKNOWN, { after: 4, ms: 120 });
      await page.waitForTimeout(800);
      expect(await page.getByRole('alert').count()).toBe(0);
      await page.keyboard.type(PIN, { delay: 90 });
      await page.getByRole('navigation', { name: 'Menu' }).waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);
});
