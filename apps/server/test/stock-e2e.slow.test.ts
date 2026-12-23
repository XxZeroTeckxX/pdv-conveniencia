// O estoque dentro da página do produto, no Edge do Windows: dar baixa, corrigir a
// quantidade e o vencido que já foi vendido.
import type { Page, Route } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { createProduct } from '../src/products/products.ts';
import { removeStock } from '../src/stock/adjustments.ts';
import { createEntry } from '../src/stock/entries.ts';
import { insertMovement, productLedger } from '../src/stock/ledger.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, openArea, useEdge } from './helpers/edge.ts';

const PIN = '2580';
const TODAY = '2026-12-20'; // o relógio do teste (startAuthApp)

const edge = useEdge();

function product(ctx: AuthApp, name: string): number {
  return createProduct(
    ctx.database.current,
    {
      name,
      categoryId: null,
      priceCents: 550,
      refCost: 30_000,
      minStockMilli: 0,
      tracksExpiry: true,
      expiryAlertDays: null,
      codes: [],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  ).id;
}

/** Recebe no dia da validade, para poder ter mercadoria vencida hoje. */
function receive(ctx: AuthApp, productId: number, packs: number, expiryDate: string): void {
  const day = new Date(`${expiryDate < TODAY ? expiryDate : TODAY}T15:00:00.000Z`);
  createEntry(
    ctx.database.current,
    {
      note: null,
      lines: [{ productId, packCode: null, packs, totalCostCents: packs * 300, expiryDate }],
    },
    SYSTEM_ACTOR,
    day,
  );
}

/** Vendido sem estoque: o negativo sem lote. */
function sell(ctx: AuthApp, productId: number, units: number): void {
  insertMovement(
    ctx.database.current,
    { productId, lotId: null, type: 'sale', qtyMilli: -units * 1000, costCents: -units * 300 },
    SYSTEM_ACTOR,
    ctx.clock.time.toISOString(),
  );
}

/** Só a pessoa e um produto com as entradas dadas, na página dele. */
async function openProduct(received: readonly [packs: number, expiryDate: string][]) {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const id = product(ctx, 'Iogurte');
  for (const [packs, expiryDate] of received) receive(ctx, id, packs, expiryDate);
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage();
  await enterWithPin(page, address, 'Loja', PIN);
  await page.goto(`${address}/produtos/${String(id)}`);
  const panel = page.getByRole('region', { name: 'Em estoque' });
  await panel.getByRole('button', { name: 'Corrigir quantidade' }).waitFor();
  return { ctx, id, page, panel };
}

/** Outro computador tira tudo o que há com a validade. */
function removeAll(ctx: AuthApp, productId: number, qtyMilli: number, expiryDate: string): void {
  removeStock(
    ctx.database.current,
    { productId, reason: 'loss', qtyMilli, expiryDate, note: null },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
}

/** A tela busca os números de novo, como faz a cada minuto e ao voltar para ela. */
async function refresh(page: Page): Promise<void> {
  await page.waitForTimeout(2100);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
}

/** O servidor grava, e a resposta não chega (uma vez). */
async function loseAnswer(page: Page, address: string): Promise<void> {
  await page.route(
    address,
    async (route: Route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
}

describe('janelas do estoque com o número mudando por baixo (Edge)', () => {
  it('a contagem feita sobre o número velho não vale sobre o novo', async () => {
    const { ctx, id, page, panel } = await openProduct([[10, '2027-03-11']]);
    try {
      await panel.getByRole('button', { name: 'Corrigir quantidade' }).click();
      const count = page.getByRole('dialog', { name: 'Corrigir quantidade' });
      await count.getByText('O sistema tem 10.').waitFor();
      removeAll(ctx, id, 1000, '2027-03-11');
      await refresh(page);
      await count.getByText('Mudou enquanto você contava: tinha 10 e agora tem 9.').waitFor();
      // Contou 10 antes de a outra pessoa tirar 1.
      await count.getByLabel('Quantidade contada').fill('10');
      await count.getByLabel('Validade da unidade a mais').fill('11/03/2027');
      const save = count.getByRole('button', { name: 'Corrigir' });
      await save.click();
      await count.getByText('o sistema tinha 10 e agora tem 9').waitFor();
      expect(productLedger(ctx.database.current, id).totalQtyMilli).toBe(9000);
      // Avisada, a pessoa confere e corrige.
      await count.getByLabel('Quantidade contada').fill('9');
      await save.click();
      await panel.getByText('A quantidade já estava certa.').waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a contagem que ficou sem resposta vai de novo igual', async () => {
    const { ctx, id, page, panel } = await openProduct([[3, '2027-03-11']]);
    try {
      await panel.getByRole('button', { name: 'Corrigir quantidade' }).click();
      const count = page.getByRole('dialog', { name: 'Corrigir quantidade' });
      await count.getByLabel('Quantidade contada').fill('5');
      await count.getByLabel('Validade das 2 unidades a mais').fill('30/11/2027');
      await loseAnswer(page, '**/api/stock/counts');
      const save = count.getByRole('button', { name: 'Corrigir' });
      await save.click();
      await count.getByText('Sem conexão com o servidor.').waitFor();
      await count.getByText('O sistema tem 5.').waitFor();
      await save.click();
      await panel.getByText('Quantidade corrigida (+2).').waitFor();
      expect(productLedger(ctx.database.current, id).totalQtyMilli).toBe(5000);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a frase da baixa sai quando o estoque muda, e a própria contagem não assusta', async () => {
    const { ctx, id, page, panel } = await openProduct([[10, '2027-03-11']]);
    try {
      await panel.getByRole('button', { name: 'Dar baixa' }).click();
      const removal = page.getByRole('dialog', { name: 'Dar baixa' });
      await removal.getByRole('button', { name: 'Perda' }).click();
      await removal.getByLabel('Quantas unidades saem').fill('1');
      await removal.getByRole('button', { name: 'Dar baixa' }).click();
      const done = panel.getByText('Baixa feita. Em estoque agora: 9.');
      await done.waitFor();
      await refresh(page);
      expect(await done.count()).toBe(1);
      removeAll(ctx, id, 4000, '2027-03-11');
      await refresh(page);
      await panel.locator('.price', { hasText: '5' }).waitFor();
      expect(await done.count()).toBe(0);

      await panel.getByRole('button', { name: 'Corrigir quantidade' }).click();
      const count = page.getByRole('dialog', { name: 'Corrigir quantidade' });
      await count.getByLabel('Quantidade contada').fill('3');
      await loseAnswer(page, '**/api/stock/counts');
      await count.getByRole('button', { name: 'Corrigir' }).click();
      await count.getByText('O sistema tem 3.').waitFor();
      expect(await count.getByText('Mudou enquanto você contava').count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('o vencido que já saiu não manda contar nem receber', async () => {
    const { ctx, id, page, panel } = await openProduct([[3, '2026-12-10']]);
    try {
      await panel.getByRole('button', { name: 'Dar baixa' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Dar baixa no vencido?' });
      await loseAnswer(page, '**/api/stock/adjustments');
      await dialog.getByRole('button', { name: 'Dar baixa' }).click();
      await dialog.getByText('Já saiu do estoque: não há mais nada com essa validade.').waitFor();
      await dialog.getByRole('button', { name: 'Fechar' }).click();
      expect(await page.getByRole('dialog').count()).toBe(0);
      expect(productLedger(ctx.database.current, id).totalQtyMilli).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a validade escolhida que sumiu pede outra escolha', async () => {
    const { ctx, id, page, panel } = await openProduct([
      [1, '2027-01-10'],
      [5, '2027-03-11'],
    ]);
    try {
      await panel.getByRole('button', { name: 'Dar baixa' }).click();
      const remove = page.getByRole('dialog', { name: 'Dar baixa' });
      await remove.getByRole('button', { name: 'Quebra' }).click();
      await remove.getByLabel('Quantas unidades saem').fill('1');
      const from = remove.getByLabel('De qual validade');
      await from.selectOption({ label: 'Vence 10/01/2027 · 1 em estoque' });
      removeAll(ctx, id, 1000, '2027-01-10');
      await refresh(page);
      await expect.poll(() => from.locator('option').count()).toBe(2);
      const save = remove.getByRole('button', { name: 'Dar baixa' });
      await save.click();
      await remove.getByText('A validade escolhida não está mais no estoque.').waitFor();
      await save.click();
      await panel.getByText('Baixa feita. Em estoque agora: 4.').waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);
});

describe('estoque do produto (Edge)', () => {
  it('contar o que a loja já tinha não é lucro, e o custo digitado depois vale', async () => {
    const { ctx, id, page, panel } = await openProduct([]);
    try {
      ctx.database.current.prepare('UPDATE products SET ref_cost = 0, tracks_expiry = 0').run();
      await page.reload();
      await panel.getByRole('button', { name: 'Corrigir quantidade' }).click();
      const count = page.getByRole('dialog', { name: 'Corrigir quantidade' });
      await count.getByLabel('Quantidade contada').fill('48');
      await count.getByText('Vão entrar 48.').waitFor();
      await count.getByText('Já estava na loja? Digite depois o custo no cadastro.').waitFor();
      await count.getByRole('button', { name: 'Corrigir' }).click();
      await panel.getByText('Quantidade corrigida (+48). É o estoque que a loja já').waitFor();
      await page.getByLabel('Custo (R$)').fill('3,08');
      await page.getByRole('button', { name: 'Salvar', exact: true }).click();
      await page.getByText('Salvo.').waitFor();
      expect(productLedger(ctx.database.current, id).lots).toMatchObject([
        { qtyMilli: 48_000, costCents: 14_784 },
      ]);
      await openArea(page, 'Relatórios');
      const profit = page.getByRole('region', { name: /^Lucro de/ });
      await profit.getByText('0,00').waitFor();
      expect(await page.locator('main').innerText()).not.toContain('147,84');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a mesma validade é uma só na baixa, e o vencido já vendido pede para contar', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    const leite = product(ctx, 'Leite');
    receive(ctx, leite, 22, '2027-03-11');
    receive(ctx, leite, 12, '2027-03-11');
    const iogurte = product(ctx, 'Iogurte');
    receive(ctx, iogurte, 5, '2026-12-10');
    sell(ctx, iogurte, 3);
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage();
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      const panel = page.getByRole('region', { name: 'Em estoque' });

      await page.goto(`${address}/produtos/${String(leite)}`);
      await panel.getByText('Vence 11/03/2027').waitFor();
      expect(await panel.innerText()).toContain('34');
      await panel.getByRole('button', { name: 'Dar baixa' }).click();
      const remove = page.getByRole('dialog', { name: 'Dar baixa' });
      expect(await remove.getByLabel('De qual validade').locator('option').allInnerTexts()).toEqual(
        [
          'Tanto faz: primeiro o vencido, depois o que vence antes',
          'Vence 11/03/2027 · 34 em estoque',
        ],
      );
      await remove.getByRole('button', { name: 'Quebra' }).click();
      await remove.getByLabel('Quantas unidades saem').fill('1,5');
      await remove.getByRole('button', { name: 'Dar baixa' }).click();
      await remove.getByText('"1,5" não é um número inteiro.').waitFor();
      await remove.getByLabel('Quantas unidades saem').fill('30');
      await remove
        .getByLabel('De qual validade')
        .selectOption({ label: 'Vence 11/03/2027 · 34 em estoque' });
      await remove.getByRole('button', { name: 'Dar baixa' }).click();
      await panel.getByText('Baixa feita. Em estoque agora: 4.').waitFor();

      // 5 vencidas, 3 já vendidas: dar baixa em 5 deixaria −3. A janela manda contar.
      await page.goto(`${address}/produtos/${String(iogurte)}`);
      await panel.getByText('Venceu 10/12/2026').waitFor();
      await panel.getByRole('button', { name: 'Dar baixa' }).first().click();
      const wait = page.getByRole('dialog', { name: 'Conte antes de dar baixa' });
      expect(await wait.innerText()).toContain(
        'O sistema tem 5 unidades com validade 10/12/2026, mas há 3 vendidos sem estoque.',
      );
      await wait.getByRole('button', { name: 'Corrigir quantidade' }).click();
      const count = page.getByRole('dialog', { name: 'Corrigir quantidade' });
      await count.getByLabel('Quantidade contada').fill('0');
      await count.getByRole('button', { name: 'Corrigir' }).click();
      await panel.getByText('Quantidade corrigida (−2).').waitFor();
      expect(productLedger(ctx.database.current, iogurte)).toMatchObject({
        lots: [],
        lotless: { qtyMilli: 0, costCents: 0 },
        totalQtyMilli: 0,
      });
    } finally {
      await page.close();
    }
  }, 120_000);

  it('corrigir quantidade pede a validade do que sobra e não apaga a venda do meio', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    const cafe = product(ctx, 'Café');
    receive(ctx, cafe, 5, '2026-12-10');
    sell(ctx, cafe, 3);
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage();
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      await page.goto(`${address}/produtos/${String(cafe)}`);
      const panel = page.getByRole('region', { name: 'Em estoque' });
      await panel.getByRole('button', { name: 'Corrigir quantidade' }).click();
      const count = page.getByRole('dialog', { name: 'Corrigir quantidade' });
      const save = count.getByRole('button', { name: 'Corrigir' });
      await count.getByLabel('Quantidade contada').fill('2');
      expect(await count.innerText()).toContain('É o que o sistema tem.');
      expect(await count.getByPlaceholder('dd/mm/aaaa').count()).toBe(0);
      // Contou 3 e o sistema tem 2: sobra 1, mesmo com 5 no lote vencido.
      await count.getByLabel('Quantidade contada').fill('3');
      const expiry = count.getByLabel('Validade da unidade a mais');
      await save.click();
      await count.getByText('Digite a validade das unidades a mais').waitFor();
      await expiry.fill('31/11/2027');
      await save.click();
      await count.getByText('A data "31/11/2027" não existe. Use dd/mm/aaaa.').waitFor();
      await expiry.fill('30/11/2027');

      // Uma venda em outro aparelho, antes de salvar.
      sell(ctx, cafe, 1);
      await save.click();
      await count
        .getByText('O estoque mudou enquanto você contava: o sistema tinha 2 e agora tem 1.')
        .waitFor();
      await count.getByText('Vão entrar 2.').waitFor(); // a janela já mostra o de agora
      await count.getByLabel('Validade das 2 unidades a mais').waitFor();
      await count.getByLabel('Quantidade contada').fill('1');
      await save.click();
      await panel.getByText('A quantidade já estava certa.').waitFor();
      expect(productLedger(ctx.database.current, cafe).totalQtyMilli).toBe(1000);
    } finally {
      await page.close();
    }
  }, 120_000);
});
