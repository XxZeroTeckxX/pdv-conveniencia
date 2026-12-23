// Layout na resolução mínima (1024 × 768), no Edge do Windows
// dirigido pelo playwright-core, como o teste da venda. Tamanhos reais de janela: nada pode pedir rolagem para o lado.
import { type Locator, type Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { closeCash, openCash } from '../src/cash/sessions.ts';
import { createCategory, updateCategory } from '../src/products/categories.ts';
import { createProduct } from '../src/products/products.ts';
import { createCombo } from '../src/promotions/promotions.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { createEntry } from '../src/stock/entries.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, openArea, useEdge } from './helpers/edge.ts';

const MIN_VIEWPORT = { width: 1024, height: 768 };
const PIN = '2580';

const edge = useEdge();

interface Store {
  ctx: AuthApp;
  address: string;
  productId: number;
}

/** Loja com o usuário único e um produto com lote de validade. */
async function openStore(): Promise<Store> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const db = ctx.database.current;
  const productId = createProduct(
    db,
    {
      name: 'Coca-Cola Lata 350ml',
      categoryId: null,
      priceCents: 700,
      refCost: 32_000,
      minStockMilli: 12_000,
      tracksExpiry: true,
      expiryAlertDays: null,
      codes: [{ code: '7894900011517', factorMilli: 1000 }],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  ).id;
  createEntry(
    db,
    {
      note: null,
      lines: [
        {
          productId,
          packCode: '7894900011517',
          packs: 24,
          totalCostCents: 7680,
          expiryDate: '2027-06-30',
        },
      ],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  return { ctx, address, productId };
}

/** Abre a página na resolução mínima e entra com o PIN (usuário único: direto no PIN). */
async function enter(store: Store): Promise<Page> {
  const page = await edge.newPage(MIN_VIEWPORT);
  await enterWithPin(page, store.address, 'Loja', PIN);
  return page;
}

/** Largura do conteúdo × largura visível: maior que a visível é rolagem para o lado. */
async function widths(target: Locator): Promise<{ content: number; visible: number }> {
  return target.evaluate((element) => {
    // Roda no Edge; o projeto do servidor não tem os tipos do navegador.
    const box = element as unknown as { scrollWidth: number; clientWidth: number };
    return { content: box.scrollWidth, visible: box.clientWidth };
  });
}

describe('layout na resolução mínima (Edge, 1024 × 768)', () => {
  it('a janela "Dar baixa" cabe sem rolagem para o lado', async () => {
    const store = await openStore();
    const page = await enter(store);
    try {
      await page.goto(`${store.address}/produtos/${String(store.productId)}`);
      await page.getByRole('button', { name: 'Dar baixa' }).click();
      const form = page.locator('[role=dialog] form');
      await form.waitFor();
      const { content, visible } = await widths(form);
      expect(content).toBeLessThanOrEqual(visible);
    } finally {
      await page.close();
    }
  }, 120_000);

  it('categoria com nome longo não cobre o campo vizinho no cadastro do produto', async () => {
    const store = await openStore();
    const db = store.ctx.database.current;
    // Nome no tamanho máximo (40), desativada: na tela vira "… (desativada)".
    const now = store.ctx.clock.time;
    const category = createCategory(
      db,
      { name: 'Produtos de higiene pessoal e limpeza ok' },
      SYSTEM_ACTOR,
      now,
    );
    db.prepare('UPDATE products SET category_id = ? WHERE id = ?').run(
      category.id,
      store.productId,
    );
    updateCategory(db, category.id, { active: false }, SYSTEM_ACTOR, now);
    const page = await enter(store);
    try {
      await page.goto(`${store.address}/produtos/${String(store.productId)}`);
      const select = page.getByLabel('Categoria');
      await expect.poll(() => select.inputValue(), { timeout: 5_000 }).toBe(String(category.id));
      const cell = await select.evaluate((element) => {
        // Roda no Edge; o projeto do servidor não tem os tipos do navegador.
        type Box = { right: number };
        const field = element as unknown as {
          getBoundingClientRect: () => Box;
          closest: (selector: string) => { getBoundingClientRect: () => Box } | null;
        };
        return {
          field: field.getBoundingClientRect().right,
          label: field.closest('label')?.getBoundingClientRect().right ?? 0,
        };
      });
      expect(cell.field).toBeLessThanOrEqual(cell.label + 1);
    } finally {
      await page.close();
    }
  }, 120_000);

  it('página comprida não ganha rolagem para o lado', async () => {
    const store = await openStore();
    const page = await enter(store);
    try {
      // A Ajuda passa da altura da tela: aparece a barra vertical, que come a largura.
      await page.goto(`${store.address}/ajuda`);
      await page.getByRole('heading', { name: 'Como usar' }).waitFor();
      const { content, visible } = await widths(page.locator('html'));
      expect(visible).toBeLessThan(MIN_VIEWPORT.width);
      expect(content).toBeLessThanOrEqual(visible);
    } finally {
      await page.close();
    }
  }, 120_000);

  it('app do caixa fora de tela cheia, no tamanho mínimo, não rola para o lado', async () => {
    const store = await openStore();
    // A janela do app tem no mínimo 1024 px contando a moldura do Windows: a página fica com
    // uns 1008 px, e a barra vertical ainda come 15 a 17.
    const page = await edge.newPage({ width: 1008, height: 700 });
    try {
      await enterWithPin(page, store.address, 'Loja', PIN);
      for (const path of ['/ajuda', '/venda', '/produtos', '/relatorios']) {
        await page.goto(`${store.address}${path}`);
        await page.locator('main').waitFor();
        const { content, visible } = await widths(page.locator('html'));
        expect({ path, content }).toEqual({ path, content: visible });
      }
    } finally {
      await page.close();
    }
  }, 120_000);

  it('a tabela dos dias anteriores do caixa não estica a página', async () => {
    const store = await openStore();
    const db = store.ctx.database.current;
    // Doze dias com diferença grande no dinheiro, no Pix e nos cartões: a tabela fica na
    // largura máxima, e a página, comprida (a barra vertical também come largura).
    for (let day = 8; day < 20; day += 1) {
      const date = `2026-12-${String(day).padStart(2, '0')}`;
      openCash(db, { openingFloatCents: 0 }, SYSTEM_ACTOR, new Date(`${date}T21:00:00.000Z`));
      closeCash(
        db,
        {
          count: { notes: { '20000': 60 }, coinsCents: 34_567 },
          leftInDrawerCents: 0,
          checked: { pix: 1_234_567, debit: 1_234_567, credit: 1_234_567 },
          note: null,
        },
        SYSTEM_ACTOR,
        new Date(`${date}T23:00:00.000Z`),
      );
    }
    openCash(db, { openingFloatCents: 1_234_567 }, SYSTEM_ACTOR, store.ctx.clock.time);
    const page = await enter(store);
    try {
      await page.goto(`${store.address}/caixa/anteriores?de=2026-12-01&ate=2026-12-31`);
      await page.getByRole('columnheader', { name: 'Pix e cartão' }).waitFor();
      const { content, visible } = await widths(page.locator('html'));
      expect(visible).toBeLessThan(MIN_VIEWPORT.width);
      expect(content).toBeLessThanOrEqual(visible);
    } finally {
      await page.close();
    }
  }, 120_000);

  it('"Últimas vendas" da venda cabe com nº de 5 dígitos e pagamento dividido', async () => {
    const store = await openStore();
    const cash = openCash(
      store.ctx.database.current,
      { openingFloatCents: 10_000 },
      SYSTEM_ACTOR,
      store.ctx.clock.time,
    );
    const page = await enter(store);
    try {
      // Daqui a umas semanas de loja: números de venda com 5 dígitos.
      const sales = [15_230, 15_229, 15_228, 15_227, 15_226].map((id) => ({
        id,
        businessDate: '2026-12-20',
        at: '2026-12-20T21:00:00.000Z',
        actor: 'Loja',
        status: 'completed',
        totalCents: 123_456,
        refundedCents: 0,
        itemCount: 3,
        methods: ['cash', 'pix', 'debit'],
      }));
      await page.route(`**/api/sales?cashSessionId=${String(cash.session.id)}&limit=5`, (route) =>
        route.fulfill({ json: { sales, nextBeforeId: null } }),
      );
      await openArea(page, 'Vender');
      await page.getByRole('heading', { name: 'Últimas vendas' }).waitFor();
      const { content, visible } = await widths(page.locator('html'));
      expect(content).toBeLessThanOrEqual(visible);
      const card = await widths(page.locator('.sale-recent'));
      expect(card.content).toBeLessThanOrEqual(card.visible);
    } finally {
      await page.close();
    }
  }, 120_000);

  it('nome comprido e sem espaços quebra, em vez de empurrar a tela', async () => {
    const store = await openStore();
    const db = store.ctx.database.current;
    const now = store.ctx.clock.time;
    const name = 'Energético'.repeat(8);
    db.prepare('UPDATE products SET name = ? WHERE id = ?').run(name, store.productId);
    openCash(db, { openingFloatCents: 0 }, SYSTEM_ACTOR, now);
    const combo = createCombo(
      db,
      {
        name: 'Promoção'.repeat(7),
        priceCents: 1200,
        groups: [{ qtyMilli: 2000, productIds: [store.productId] }],
      },
      SYSTEM_ACTOR,
      now,
    );
    const { sale } = finalizeSale(
      db,
      {
        clientId: 'venda-layout-0001',
        lines: [
          { productId: store.productId, code: '7894900011517', packs: 2, unitPriceCents: 700 },
        ],
        payments: [{ method: 'cash', amountCents: 1200 }],
      },
      SYSTEM_ACTOR,
      now,
    );
    const page = await enter(store);
    try {
      const paths = [
        '/',
        '/produtos',
        `/produtos/${String(store.productId)}`,
        '/combos',
        `/combos/${String(combo.id)}`,
        '/entradas/1',
        '/vendas',
        `/vendas/${String(sale.id)}`,
        '/caixa',
        '/relatorios?aba=vendas',
        '/relatorios?aba=mais-vendidos',
        '/relatorios?aba=estoque',
        '/relatorios?aba=lucro',
      ];
      for (const path of paths) {
        await page.goto(`${store.address}${path}`);
        await page.locator('main h1').first().waitFor();
        await page.waitForLoadState('networkidle');
        const { content, visible } = await widths(page.locator('html'));
        expect({ path, content }).toEqual({ path, content: visible });
        // Nem a tabela pede para rolar dentro do cartão.
        const cards = await page.locator('main .card, main .table-scroll').evaluateAll((boxes) =>
          boxes.map((box) => {
            const size = box as unknown as { scrollWidth: number; clientWidth: number };
            return size.scrollWidth - size.clientWidth;
          }),
        );
        expect({ path, wider: cards.filter((extra) => extra > 0) }).toEqual({ path, wider: [] });
      }
    } finally {
      await page.close();
    }
  }, 120_000);
});
