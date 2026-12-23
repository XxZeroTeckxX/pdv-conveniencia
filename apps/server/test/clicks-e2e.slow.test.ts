// Clique duplo e listas: o 2º clique não age no que apareceu no
// lugar do botão, "Mostrar mais" não repete linhas, e voltar de um item não perde o lugar.
import { type Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { createEntry } from '../src/stock/entries.ts';
import { addUser, startAuthApp } from './helpers/auth-app.ts';
import { doubleClick, enterWithPin, useEdge } from './helpers/edge.ts';

const PIN = '2580';
const code = (n: number): string => `COD${String(n).padStart(4, '0')}`;

const edge = useEdge();

/** Loja com 120 produtos, 60 vendas e 60 entradas: tudo passa de uma página. */
async function openStore(): Promise<{ page: Page; address: string }> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const db = ctx.database.current;
  const now = ctx.clock.time;
  const ids: number[] = [];
  for (let n = 1; n <= 120; n += 1) {
    const product = createProduct(
      db,
      {
        name: `Produto ${String(n).padStart(3, '0')}`,
        categoryId: null,
        priceCents: 500,
        refCost: 0,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        codes: [{ code: code(n), factorMilli: 1000 }],
      },
      SYSTEM_ACTOR,
      now,
    );
    ids.push(product.id);
  }
  const first = ids[0] ?? 0;
  for (let n = 1; n <= 60; n += 1) {
    const line = { productId: first, packCode: code(1), packs: 10, totalCostCents: 1000 };
    const note = `Nota ${String(n).padStart(2, '0')}`;
    createEntry(db, { note, lines: [{ ...line, expiryDate: null }] }, SYSTEM_ACTOR, now);
  }
  openCash(db, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, now);
  for (let n = 1; n <= 60; n += 1) {
    finalizeSale(
      db,
      {
        clientId: `venda-de-teste-${String(n).padStart(4, '0')}`,
        lines: [{ productId: first, code: code(1), packs: 1, unitPriceCents: 500 }],
        expectedTotalCents: 500,
        payments: [{ method: 'cash', amountCents: 500 }],
      },
      SYSTEM_ACTOR,
      now,
    );
  }
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage({ width: 1366, height: 768 });
  page.setDefaultTimeout(8_000);
  await enterWithPin(page, address, 'Loja', PIN);
  return { page, address };
}

const path = (page: Page): string => new URL(page.url()).pathname;

describe('clique duplo (Edge)', () => {
  it('não mexe na página que abriu nem na tela de trás', async () => {
    const { page, address } = await openStore();
    try {
      // Linha da lista: abre o produto, e o 2º clique não marca nada nele.
      for (const name of ['Produto 001', 'Produto 003', 'Produto 005', 'Produto 008']) {
        await page.goto(`${address}/produtos`);
        const row = page.locator('tr').filter({ hasText: name });
        await row.waitFor();
        for (const target of [row.locator('a'), row.locator('td').nth(2)]) {
          await doubleClick(page, target);
          await page.getByRole('heading', { name }).waitFor();
          const field = (label: string) => page.getByLabel(label, { exact: true });
          expect(await field('Código').count(), name).toBe(1);
          expect(await field('Fora de linha').isChecked(), name).toBe(false);
          expect(await field('Tem validade').isChecked(), name).toBe(false);
          await page.goBack();
          await row.waitFor();
        }
      }
      // Salvar um produto novo: volta para a lista, e o 2º clique não abre outro cadastro.
      await page.goto(`${address}/produtos/novo`);
      await page.getByLabel('Nome').fill('Amendoim 100g');
      await page.getByLabel('Preço de venda (R$)').fill('4,00');
      await doubleClick(page, page.getByRole('button', { name: 'Salvar' }), 250);
      await page.getByText('Amendoim 100g cadastrado').waitFor();
      await page.waitForTimeout(300);
      expect(path(page)).toBe('/produtos');

      // Vender: escolher na busca e concluir a venda.
      await page.goto(`${address}/venda`);
      await page.getByText('Últimas vendas').waitFor();
      for (const y of [0, 3, 6]) {
        await page.keyboard.press('F2');
        await page.getByLabel('Nome do produto').fill('produto 01');
        await doubleClick(page, page.getByRole('option').nth(y));
        await page.waitForTimeout(150);
        expect(path(page)).toBe('/venda');
      }
      expect(await page.locator('.sale-cart tbody tr').count()).toBe(3);
      await page.getByRole('button', { name: /^Receber/ }).click();
      await page.getByRole('button', { name: /^Dinheiro/ }).click();
      await doubleClick(page, page.getByRole('button', { name: /^Concluir venda/ }));
      const receipt = page.getByRole('region', { name: 'Comprovante' });
      await receipt.waitFor();
      await page.waitForTimeout(300);
      expect(path(page)).toBe('/venda');
      expect(await receipt.count()).toBe(1);
    } finally {
      await page.close();
    }
  }, 90_000);

  it('"Mostrar mais" não repete linhas, e voltar não perde o lugar', async () => {
    const { page, address } = await openStore();
    try {
      // O servidor demora 300 ms: os dois cliques caem antes da resposta.
      await page.route(/\/api\/(sales|stock)/, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await route.continue();
      });
      const lists = [
        { path: '/entradas', rows: 60, item: 'tbody tr a' },
        { path: '/vendas?dia=todos', rows: 60, item: 'tbody tr a' },
        { path: '/produtos', rows: 100, item: 'tbody tr a' },
      ];
      for (const list of lists) {
        await page.goto(`${address}${list.path}`);
        const rows = page.locator('table.table tbody tr');
        await expect.poll(() => rows.count(), { timeout: 5000 }).toBe(50);
        await doubleClick(page, page.getByRole('button', { name: 'Mostrar mais' }));
        await expect.poll(() => rows.count(), { timeout: 5000 }).toBe(list.rows);
        await page.waitForTimeout(500);
        expect(await rows.count(), list.path).toBe(list.rows);

        // Abre a penúltima e volta: as mesmas linhas, no mesmo lugar.
        const link = page.locator(list.item).nth(list.rows - 2);
        await link.scrollIntoViewIfNeeded();
        const before = await page.evaluate('window.scrollY');
        expect(before).toBeGreaterThan(500);
        await link.click();
        await page.getByRole('button', { name: 'Voltar' }).click();
        await expect.poll(() => rows.count(), { timeout: 5000 }).toBe(list.rows);
        await expect.poll(() => page.evaluate('window.scrollY')).toBe(before);
      }
    } finally {
      await page.close();
    }
  }, 90_000);

  it('lista com a conta exata da página não oferece "Mostrar mais"', async () => {
    const { page, address } = await openStore();
    try {
      await page.goto(`${address}/vendas?dia=todos`);
      await page.getByRole('button', { name: 'Mostrar mais' }).waitFor();
      for (const [url, field] of [
        ['/api/sales?limit=60', 'sales'],
        ['/api/stock/entries?limit=60', 'entries'],
        ['/api/stock/products/1/movements?limit=120', 'movements'],
      ] as const) {
        const response = await page.request.get(`${address}${url}`);
        const body = (await response.json()) as Record<string, unknown[]> & {
          nextBeforeId: number | null;
        };
        expect(body[field]?.length, url).toBeGreaterThanOrEqual(60);
        expect(body.nextBeforeId, url).toBeNull();
      }
    } finally {
      await page.close();
    }
  }, 60_000);
});
