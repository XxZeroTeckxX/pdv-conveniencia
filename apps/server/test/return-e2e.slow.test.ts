// Devolver, cancelar e procurar venda no Edge do Windows, com o que dá errado numa
// loja: a resposta que se perde, o servidor lento, dois aparelhos na mesma venda e o caixa
// fechado.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { closeCash, openCash } from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { createEntry } from '../src/stock/entries.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, readBarcode, useEdge, type Viewport } from './helpers/edge.ts';

const PIN = '2580';
const GUARANA = '7891000100103';
const PILSEN = '7891000200100';
const PACK = '17891000200107';
// Sexta 18/12, com a loja aberta até as 02:00: a venda das 00:50 é do caixa de sexta.
const FRIDAY = new Date('2026-12-18T21:00:00.000Z');
const AFTER_MIDNIGHT = new Date('2026-12-19T03:50:00.000Z');

/** O campo "Produto vendido", para saber se o cursor está nele. */
const PLACEHOLDER = 'Nome ou código';

const edge = useEdge();

function product(ctx: AuthApp, name: string, code: string, pack?: string): number {
  return createProduct(
    ctx.database.current,
    {
      name,
      categoryId: null,
      priceCents: 500,
      refCost: 20_000,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes: [
        { code, factorMilli: 1000 },
        ...(pack === undefined
          ? []
          : [{ code: pack, factorMilli: 12_000, label: 'Fardo 12', ownPriceCents: 4990 }]),
      ],
    },
    SYSTEM_ACTOR,
    FRIDAY,
  ).id;
}

let sales = 0;
function sell(
  ctx: AuthApp,
  lines: { productId: number; code: string; packs: number; unitPriceCents: number }[],
  at = ctx.clock.time,
  /** Quanto foi no crédito; o resto, em dinheiro. */
  creditCents = 0,
): number {
  sales += 1;
  const total = lines.reduce((sum, line) => sum + line.packs * line.unitPriceCents, 0);
  const inCash = { method: 'cash', amountCents: total - creditCents } as const;
  return finalizeSale(
    ctx.database.current,
    {
      clientId: `venda-devolver-${String(sales).padStart(4, '0')}`,
      lines,
      payments:
        creditCents === 0 ? [inCash] : [{ method: 'credit', amountCents: creditCents }, inCash],
    },
    SYSTEM_ACTOR,
    at,
  ).sale.id;
}

interface Store {
  ctx: AuthApp;
  address: string;
  guarana: number;
  pilsen: number;
  openPage: (viewport?: Viewport) => Promise<Page>;
}

async function openStore(cashAt: Date | null = FRIDAY): Promise<Store> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const guarana = product(ctx, 'Guaraná Lata 350ml', GUARANA);
  const pilsen = product(ctx, 'Cerveja Pilsen 350ml', PILSEN, PACK);
  createEntry(
    ctx.database.current,
    {
      note: null,
      lines: [
        { productId: guarana, packCode: null, packs: 60, totalCostCents: 12_000, expiryDate: null },
        { productId: pilsen, packCode: null, packs: 48, totalCostCents: 9600, expiryDate: null },
      ],
    },
    SYSTEM_ACTOR,
    FRIDAY,
  );
  if (cashAt !== null) {
    openCash(ctx.database.current, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, cashAt);
  }
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  return {
    ctx,
    address,
    guarana,
    pilsen,
    openPage: async (viewport) => {
      const page = await edge.newPage(viewport);
      await enterWithPin(page, address, 'Loja', PIN);
      return page;
    },
  };
}

const returnsOf = (ctx: AuthApp): number =>
  (ctx.database.current.prepare('SELECT count(*) AS n FROM returns').get() as { n: number }).n;

/** Abre a janela, digita quantas voltam da primeira linha e escolhe o motivo. */
async function fillReturn(page: Page, units: string): Promise<void> {
  await page.getByRole('button', { name: 'Devolver itens' }).click();
  const dialog = page.getByRole('dialog', { name: 'Devolver itens' });
  await dialog
    .getByLabel(/^Quantos voltam de/)
    .first()
    .fill(units);
  await dialog.getByLabel('Motivo').selectOption({ label: 'Cliente desistiu' });
}

describe('devolver uma venda (Edge)', () => {
  it('resposta perdida ou servidor lento: não dá para devolver duas vezes', async () => {
    const { ctx, address, guarana, openPage } = await openStore();
    const saleId = sell(ctx, [
      { productId: guarana, code: GUARANA, packs: 6, unitPriceCents: 500 },
    ]);
    const page = await openPage();
    try {
      await page.goto(`${address}/vendas/${String(saleId)}`);
      const dialog = page.getByRole('dialog', { name: 'Devolver itens' });

      // O servidor grava, e só a resposta se perde.
      await page.route('**/returns', async (route) => {
        await route.fetch();
        await route.abort();
      });
      await fillReturn(page, '2');
      await dialog.getByRole('button', { name: 'Devolver' }).click();
      await dialog.getByText('Sem conexão com o servidor').waitFor();
      await page.unroute('**/returns');
      await dialog.getByRole('button', { name: 'Voltar' }).click();
      // A página não mostra a venda intacta: diz que entrou.
      await page.getByText('Devolução feita. Devolva ao cliente R$ 10,00 em dinheiro.').waitFor();
      await page.getByText('Devolvido: 2 de 6').waitFor();
      expect(returnsOf(ctx)).toBe(1);

      // Servidor lento: a janela não fecha enquanto o pedido vai.
      let release: () => void = () => undefined;
      const slow = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/returns', async (route) => {
        await slow;
        await route.continue();
      });
      await fillReturn(page, '1');
      await dialog.getByRole('button', { name: 'Devolver' }).click();
      await dialog.getByRole('button', { name: 'Registrando…' }).waitFor();
      expect(await dialog.getByRole('button', { name: 'Voltar' }).isDisabled()).toBe(true);
      await page.keyboard.press('Escape');
      expect(await dialog.count()).toBe(1);
      release();
      await page.getByText('Devolvido: 3 de 6').waitFor();
      expect(await dialog.count()).toBe(0);
      expect(returnsOf(ctx)).toBe(2);
    } finally {
      await page.close();
    }
  }, 90_000);

  it('dois aparelhos na mesma venda: o segundo vê o que mudou', async () => {
    const { ctx, address, guarana, openPage } = await openStore();
    const saleId = sell(ctx, [
      { productId: guarana, code: GUARANA, packs: 6, unitPriceCents: 500 },
    ]);
    const [first, second] = [await openPage(), await openPage()];
    try {
      for (const page of [first, second]) await page.goto(`${address}/vendas/${String(saleId)}`);
      await fillReturn(second, '6');
      await fillReturn(first, '1');
      await first.getByRole('dialog').getByRole('button', { name: 'Devolver' }).click();
      await first.getByText('Devolvido: 1 de 6').waitFor();
      await second.getByRole('dialog').getByRole('button', { name: 'Devolver' }).click();
      await second.getByText('Esta venda teve outra devolução').waitFor();
      await second.getByText('Devolvido: 1 de 6').waitFor();
      expect(await second.getByRole('dialog').count()).toBe(0);
      expect(returnsOf(ctx)).toBe(1);
    } finally {
      await first.close();
      await second.close();
    }
  }, 90_000);

  it('a janela avisa cedo e à vista, e o fardo volta em unidades', async () => {
    const { ctx, address, guarana, pilsen, openPage } = await openStore();
    const lines = [{ productId: pilsen, code: PACK, packs: 1, unitPriceCents: 4990 }];
    for (let n = 0; n < 12; n += 1) {
      lines.push({ productId: guarana, code: GUARANA, packs: 1, unitPriceCents: 500 });
    }
    const saleId = sell(ctx, lines);
    const page = await openPage({ width: 1024, height: 768 });
    try {
      await page.goto(`${address}/vendas/${String(saleId)}`);
      const dialog = page.getByRole('dialog', { name: 'Devolver itens' });
      await page.getByRole('button', { name: 'Devolver itens' }).click();
      expect(await dialog.locator('tbody tr').first().innerText()).toContain('12 unidades');
      const units = dialog.getByLabel(/^Quantos voltam de Cerveja/);
      await units.fill('1');
      await units.press('Enter');
      // Treze linhas: a mensagem e os botões ficam no pé, sem rolar.
      const message = await dialog.getByText('Escolha o motivo.').boundingBox();
      expect((message?.y ?? 9999) + (message?.height ?? 0)).toBeLessThan(768);
      const button = await dialog.getByRole('button', { name: 'Devolver' }).boundingBox();
      expect((button?.y ?? 9999) + (button?.height ?? 0)).toBeLessThan(768);

      // A forma escolhida à mão acompanha a quantidade.
      await dialog.getByLabel('Dinheiro').fill('');
      await dialog.getByLabel('Pix').fill('4,16');
      await units.fill('2');
      expect(await dialog.getByLabel('Pix').inputValue()).toBe('8,32');
      await dialog.getByLabel('Motivo').selectOption({ label: 'Cliente desistiu' });
      expect(await dialog.getByText('Escolha o motivo.').count()).toBe(0);
      await dialog.getByRole('button', { name: 'Devolver' }).click();
      await page.getByText('Devolva ao cliente R$ 8,32 no Pix.').waitFor();
      await page.getByText('Devolvido: 2 de 12 unidades').waitFor();
      await page.getByText('2 unidades de Cerveja Pilsen 350ml').waitFor();
    } finally {
      await page.close();
    }
  }, 90_000);

  it('vários produtos, venda em duas formas: cada uma só até o que entrou nela', async () => {
    const { ctx, address, guarana, pilsen, openPage } = await openStore();
    // R$ 20,00: R$ 12,00 no crédito e R$ 8,00 em dinheiro.
    const saleId = sell(
      ctx,
      [
        { productId: guarana, code: GUARANA, packs: 3, unitPriceCents: 500 },
        { productId: pilsen, code: PILSEN, packs: 1, unitPriceCents: 500 },
      ],
      ctx.clock.time,
      1200,
    );
    const page = await openPage();
    try {
      await page.goto(`${address}/vendas/${String(saleId)}`);
      await page.getByRole('button', { name: 'Devolver itens' }).click();
      const dialog = page.getByRole('dialog', { name: 'Devolver itens' });
      const refund = async (): Promise<string[]> => [
        await dialog.getByLabel('Crédito').inputValue(),
        await dialog.getByLabel('Dinheiro').inputValue(),
      ];
      // Só com o teclado, uma linha de cada vez: o cursor já está na primeira.
      await page.keyboard.type('2');
      expect(await refund()).toEqual(['10,00', '']);
      await page.keyboard.press('Tab');
      await page.keyboard.type('1');
      expect(await refund()).toEqual(['12,00', '3,00']);

      // A forma escolhida à mão vale também quando as quantidades são apagadas e refeitas.
      await dialog.getByLabel('Crédito').fill('');
      await dialog.getByLabel('Dinheiro').fill('15,00');
      const [first, second] = [
        dialog.getByLabel(/^Quantos voltam de Guaraná/),
        dialog.getByLabel(/^Quantos voltam de Cerveja/),
      ];
      await second.fill('');
      await first.fill('');
      expect(await refund()).toEqual(['', '']);
      await first.fill('3');
      expect(await refund()).toEqual(['', '15,00']);
    } finally {
      await page.close();
    }
  }, 90_000);

  it('nome comprido sem espaços e devolução no dia seguinte: tudo à vista e com a data certa', async () => {
    const { ctx, address, openPage } = await openStore();
    const long = product(ctx, 'X'.repeat(80), 'COMPRIDO');
    // O caixa de sexta fica aberto até a manhã de sábado.
    const saleId = sell(
      ctx,
      [{ productId: long, code: 'COMPRIDO', packs: 2, unitPriceCents: 500 }],
      FRIDAY,
    );
    ctx.clock.time = new Date('2026-12-19T10:21:00.000Z');
    const page = await openPage({ width: 1024, height: 768 });
    try {
      await page.goto(`${address}/vendas/${String(saleId)}`);
      await page.getByText('Sexta, 18/12, 18:00').waitFor();
      await page.getByRole('button', { name: 'Devolver itens' }).click();
      const dialog = page.getByRole('dialog', { name: 'Devolver itens' });
      const [box, button] = [
        await dialog.locator('.card').boundingBox(),
        await dialog.getByRole('button', { name: 'Devolver' }).boundingBox(),
      ];
      expect((button?.x ?? 0) + (button?.width ?? 9999)).toBeLessThan(
        (box?.x ?? 0) + (box?.width ?? 0),
      );
      const wider = `(() => { const card = document.querySelector('[role=dialog] .card');
        return card.scrollWidth - card.clientWidth; })()`;
      expect(await page.evaluate(wider)).toBe(0);
      await page.keyboard.press('Escape');

      await fillReturn(page, '1');
      await dialog.getByRole('button', { name: 'Devolver' }).click();
      // Antes: "18/12, 07:21", onze horas antes da venda.
      await page.getByText('Sábado, 19/12, 07:21 (caixa de sexta, 18/12)').waitFor();
    } finally {
      await page.close();
    }
  }, 90_000);

  it('caixa fechado: avisa ao abrir a janela, com o caminho', async () => {
    const { ctx, address, guarana, openPage } = await openStore();
    const saleId = sell(ctx, [
      { productId: guarana, code: GUARANA, packs: 1, unitPriceCents: 500 },
    ]);
    closeCash(
      ctx.database.current,
      {
        count: { notes: { '10000': 1 }, coinsCents: 500 },
        leftInDrawerCents: 10_000,
        checked: { pix: null, debit: null, credit: null },
        note: null,
      },
      SYSTEM_ACTOR,
      ctx.clock.time,
    );
    const page = await openPage();
    try {
      await page.goto(`${address}/vendas/${String(saleId)}`);
      await page.getByRole('button', { name: 'Cancelar a venda' }).click();
      const dialog = page.getByRole('dialog', { name: 'Cancelar a venda?' });
      await dialog.getByText('O caixa está fechado').waitFor();
      expect(await dialog.getByRole('button', { name: 'Cancelar a venda' }).isDisabled()).toBe(
        true,
      );
      await dialog.getByRole('link', { name: 'Abrir o caixa' }).click();
      await page.waitForURL('**/caixa');
    } finally {
      await page.close();
    }
  }, 90_000);
});

describe('procurar venda (Edge)', () => {
  it('o cursor fica no campo, procurar de novo atualiza, e o dia é o do caixa', async () => {
    const { ctx, address, guarana, pilsen, openPage } = await openStore();
    const guaranaLine = { productId: guarana, code: GUARANA, packs: 1, unitPriceCents: 500 };
    const late = sell(ctx, [guaranaLine], AFTER_MIDNIGHT);
    sell(ctx, [{ productId: pilsen, code: PILSEN, packs: 1, unitPriceCents: 500 }]);
    const page = await openPage();
    const list = page.getByRole('region', { name: 'Vendas encontradas' });
    const typed = page.getByLabel('Produto vendido');
    try {
      await page.goto(`${address}/vendas`);
      // Abre com o cursor no campo do produto.
      await expect.poll(() => page.locator(':focus').getAttribute('placeholder')).toBe(PLACEHOLDER);
      await readBarcode(page, GUARANA);
      await expect.poll(() => list.locator('tbody tr').count()).toBe(1);
      // A segunda leitura troca a primeira, sem clicar em nada.
      await readBarcode(page, PILSEN);
      await expect.poll(() => typed.inputValue()).toBe(PILSEN);
      expect(await page.locator(':focus').getAttribute('placeholder')).toBe(PLACEHOLDER);

      // A mesma busca de novo traz a venda feita no outro aparelho.
      sell(ctx, [{ productId: pilsen, code: PILSEN, packs: 2, unitPriceCents: 500 }]);
      await page.getByRole('button', { name: 'Procurar' }).click();
      await expect.poll(() => list.locator('tbody tr').count()).toBe(2);

      // Servidor fora do ar e de volta: procurar de novo tira o erro.
      await page.route('**/api/sales?*', (route) => route.abort());
      await page.getByRole('button', { name: 'Procurar' }).click();
      await page.getByText('Sem conexão com o servidor').waitFor();
      await page.unroute('**/api/sales?*');
      await page.getByRole('button', { name: 'Procurar' }).click();
      await expect.poll(() => page.getByText('Sem conexão com o servidor').count()).toBe(0);

      // A tela se atualiza no meio da digitação: o que já foi digitado fica.
      await typed.fill('');
      await page.keyboard.type('gua', { delay: 70 });
      await page.waitForTimeout(2100);
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await page.waitForTimeout(500);
      await page.keyboard.type('rana', { delay: 70 });
      expect(await typed.inputValue()).toBe('guarana');

      // Todos os dias: a venda das 00:50 aparece no dia do caixa, e esse dia a acha.
      await page.getByLabel('Dia').fill('');
      await typed.fill('guarana');
      await typed.press('Enter');
      await list.getByText('18/12, 00:50').waitFor();
      await page.getByLabel('Dia').fill('18/12');
      await typed.click();
      expect(await page.getByLabel('Dia').inputValue()).toBe('18/12/2026');
      await typed.press('Enter');
      await expect.poll(() => list.locator('tbody tr').count()).toBe(1);
      await list.getByRole('link').first().click();
      await page.getByRole('heading', { name: `Venda nº ${String(late)}` }).waitFor();

      // No dia do calendário não há venda: a tela explica por quê.
      await page.goto(`${address}/vendas?dia=2026-12-19&produto=guarana`);
      await page.getByText('depois da meia-noite fica no dia em que o caixa abriu').waitFor();
    } finally {
      await page.close();
    }
  }, 90_000);
});
