// Janelas por cima da tela: enquanto uma está aberta, o teclado é dela.
import { type Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { createEntry } from '../src/stock/entries.ts';
import { addUser, startAuthApp } from './helpers/auth-app.ts';
import { enterWithPin, useEdge } from './helpers/edge.ts';

const PIN = '2580';
const CODE = '7891000100103';

const edge = useEdge();

async function openStore(): Promise<{ page: Page; address: string }> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const db = ctx.database.current;
  const now = ctx.clock.time;
  const product = createProduct(
    db,
    {
      name: 'Biscoito Recheado 130g',
      categoryId: null,
      priceCents: 550,
      refCost: 0,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes: [{ code: CODE, factorMilli: 1000 }],
    },
    SYSTEM_ACTOR,
    now,
  );
  const line = { productId: product.id, packCode: CODE, packs: 20, totalCostCents: 6000 };
  createEntry(db, { note: null, lines: [{ ...line, expiryDate: null }] }, SYSTEM_ACTOR, now);
  openCash(db, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, now);
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage({ width: 1024, height: 768 });
  page.setDefaultTimeout(8_000);
  await enterWithPin(page, address, 'Loja', PIN);
  return { page, address };
}

const focusInDialog = (page: Page): Promise<boolean> =>
  page
    .locator('[role=dialog]:focus-within')
    .count()
    .then((found) => found > 0);

async function readCode(page: Page): Promise<void> {
  await page.getByLabel('Código do produto').waitFor();
  await page.keyboard.type(CODE);
  await page.keyboard.press('Enter');
  await page.locator('.sale-cart tbody tr').waitFor();
}

describe('janela aberta segura o teclado (Edge)', () => {
  it('o Tab não sai da janela e o clique no vazio não tira o cursor', async () => {
    const { page, address } = await openStore();
    try {
      await page.goto(`${address}/caixa`);
      const opener = page.getByRole('button', { name: 'Retirar dinheiro' });
      await opener.click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
        await page.keyboard.press(key);
        expect(await focusInDialog(page)).toBe(true);
      }
      await dialog.getByLabel('Valor').click();
      await dialog.getByRole('heading').click();
      await page.keyboard.type('50');
      expect(await dialog.getByLabel('Valor').inputValue()).toBe('50');
      await page.keyboard.press('Escape');
      await expect.poll(() => dialog.count()).toBe(0);
      // Fechou: o foco volta para o botão que abriu.
      await expect
        .poll(() =>
          page
            .locator(':focus')
            .textContent()
            .catch(() => null),
        )
        .toBe('Retirar dinheiro');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('pergunta sem campo: o Enter não aciona o botão de trás', async () => {
    const { page, address } = await openStore();
    try {
      await page.goto(`${address}/entradas/1`);
      await page.getByRole('button', { name: 'Desfazer entrada' }).click();
      await page.getByRole('dialog').waitFor();
      expect(await focusInDialog(page)).toBe(true);
      await page.keyboard.press('Enter');
      expect(await page.getByRole('dialog').count()).toBe(1);
      expect(await page.getByText('Desfeita em').count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('em Vender, o teclado não mexe na venda por trás da janela', async () => {
    const { page, address } = await openStore();
    try {
      await page.goto(`${address}/venda`);
      await readCode(page);
      const dialog = page.getByRole('dialog');
      // Busca (F2): clique no título, e o teclado continua valendo.
      await page.keyboard.press('F2');
      await dialog.getByRole('heading').click();
      await page.keyboard.type('bisc');
      expect(await dialog.getByLabel('Nome do produto').inputValue()).toBe('bisc');
      await page.keyboard.press('Escape');
      await expect.poll(() => dialog.count()).toBe(0);
      // "Limpar tudo?" aberta: o Tab não chega ao "Tirar" de trás.
      await page.keyboard.press('Escape');
      await dialog.waitFor();
      for (const key of ['Tab', 'Tab', 'Tab']) await page.keyboard.press(key);
      expect(await focusInDialog(page)).toBe(true);
      expect(await page.locator('.sale-cart tbody tr').count()).toBe(1);
      await page.keyboard.press('Escape');
      await expect.poll(() => dialog.count()).toBe(0);
      // "Gravando a venda…" com o servidor parado: Tab e Enter não abrem o Receber de novo.
      await page.route('**/api/sales', () => undefined);
      await page.keyboard.press('F4');
      await page.keyboard.press('F6');
      await page.keyboard.press('Enter');
      await dialog.getByText('Gravando a venda').waitFor();
      for (const key of ['Tab', 'Enter', 'Tab', 'Enter']) await page.keyboard.press(key);
      expect(await page.getByLabel('Valor recebido').count()).toBe(0);
      expect(await dialog.count()).toBe(1);
    } finally {
      await page.close();
    }
  }, 60_000);
});
