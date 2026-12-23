// Ponta a ponta da venda pelo teclado: a interface compilada servida por um
// servidor de teste e o Edge do Windows dirigido pelo playwright-core, sem baixar navegador.
// Login pelo PIN, leitura, quantidade, busca (F2), pagamento misto com troco (F4, F7, F6),
// comprovante, cadastro rápido e limpar a venda, tudo pelo teclado.
import { type Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { createEntry } from '../src/stock/entries.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, openArea, useEdge } from './helpers/edge.ts';

const COCA = '2000000000015';
const COCA_FARDO = '2000000000022';
const AGUA = '2000000000084';

const edge = useEdge();

function product(
  ctx: AuthApp,
  name: string,
  priceCents: number,
  codes: { code: string; factorMilli: number; ownPriceCents?: number }[],
  units: number,
): number {
  const db = ctx.database.current;
  const id = createProduct(
    db,
    {
      name,
      categoryId: null,
      priceCents,
      refCost: 10_000,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes,
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  ).id;
  const unit = codes.find((code) => code.factorMilli === 1000)?.code ?? null;
  createEntry(
    db,
    {
      note: null,
      lines: [
        {
          productId: id,
          packCode: unit,
          packs: units,
          totalCostCents: units * 100,
          expiryDate: null,
        },
      ],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
  return id;
}

async function press(page: Page, ...keys: string[]): Promise<void> {
  for (const key of keys) await page.keyboard.press(key);
}

async function scan(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

describe('venda de ponta a ponta pelo teclado (Edge)', () => {
  it('login, leitura, busca, pagamento misto, comprovante, cadastro rápido e limpar', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    product(
      ctx,
      'Coca-Cola Lata 350ml',
      600,
      [
        { code: COCA, factorMilli: 1000 },
        { code: COCA_FARDO, factorMilli: 12_000, ownPriceCents: 6500 },
      ],
      24,
    );
    product(ctx, 'Pão Francês', 75, [{ code: 'PAO', factorMilli: 1000 }], 30);
    product(ctx, 'Água Mineral 500ml', 300, [{ code: AGUA, factorMilli: 1000 }], 12);
    await addUser(ctx, 'Dona Maria', 'owner', '2222');
    // Um segundo usuário: com um só, não há troca rápida.
    await addUser(ctx, 'Caio', 'admin', '1111');
    openCash(ctx.database.current, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, ctx.clock.time);
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });

    const page = await edge.newPage();
    try {
      // Com mais de um usuário: escolhe a pessoa e digita o PIN no teclado.
      await enterWithPin(page, address, 'Dona Maria', '2222', true);
      await openArea(page, 'Vender');
      await page.getByLabel('Código do produto').waitFor();

      // Leitura: código, quantidade com "3*", o mesmo código de novo, e a busca F2.
      await scan(page, COCA);
      await scan(page, '3*pao');
      await scan(page, COCA);
      await press(page, 'F2');
      await page.getByLabel('Nome do produto').waitFor();
      await page.keyboard.type('agua');
      await press(page, 'Enter');
      const rows = page.locator('.sale-cart tbody tr');
      await expect.poll(() => rows.count()).toBe(3);
      await expect.poll(() => rows.nth(0).innerText()).toContain('2');
      await expect
        .poll(() => page.getByRole('region', { name: 'Total da venda' }).innerText())
        .toContain('17,25');

      // Esc no pagamento volta ao carrinho sem abrir o "Limpar a venda?".
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await press(page, 'Escape');
      await page.getByLabel('Código do produto').waitFor();
      expect(await page.getByRole('dialog', { name: 'Limpar a venda' }).count()).toBe(0);
      expect(await rows.count()).toBe(3);

      // Pagamento misto: R$ 5,00 no Pix (F7) e R$ 20,00 entregues em dinheiro (F6).
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await page.keyboard.type('5');
      await press(page, 'F7');
      await page.keyboard.type('20');
      await press(page, 'F6');
      await expect
        .poll(() => page.getByRole('region', { name: 'Pagamento' }).innerText())
        .toContain('R$\u00a07,75');
      await press(page, 'Enter');
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      expect(await page.getByRole('region', { name: 'Comprovante' }).innerText()).toMatch(
        /Troco\s+R\$\s7,75/,
      );
      // Valores alinhados à direita nas tabelas.
      expect(
        await page
          .locator('.sale-receipt td.money')
          .first()
          .evaluate(
            (cell) =>
              // Roda no Edge; o projeto do servidor não tem os tipos do navegador.
              (
                globalThis as unknown as {
                  getComputedStyle: (element: unknown) => { textAlign: string };
                }
              ).getComputedStyle(cell).textAlign,
          ),
      ).toBe('right');

      // Código sem cadastro: cadastro rápido e a venda continua, com o aviso de estoque.
      await scan(page, 'BALA1');
      await page.getByRole('dialog', { name: 'Cadastro rápido' }).waitFor();
      await page.keyboard.type('Bala de Morango', { delay: 70 }); // sem a pausa, é o leitor
      await press(page, 'Tab');
      await page.keyboard.type('0,50');
      await press(page, 'Enter');
      await expect.poll(() => rows.count()).toBe(1);
      await expect.poll(() => rows.nth(0).innerText()).toContain('Sem estoque');

      // Troca rápida (F12) por cima da venda: Del e Esc não agem na venda por trás.
      await press(page, 'F12');
      await page.getByRole('dialog', { name: 'Trocar usuário' }).waitFor();
      await press(page, 'Delete', 'Escape');
      await expect.poll(() => page.getByRole('dialog', { name: 'Trocar usuário' }).count()).toBe(0);
      expect(await page.getByRole('dialog', { name: 'Limpar a venda' }).count()).toBe(0);
      expect(await rows.count()).toBe(1);

      // Esc pergunta; o Enter (como o do leitor) não limpa; a tecla S limpa.
      await press(page, 'Escape');
      await page.getByRole('dialog', { name: 'Limpar a venda' }).waitFor();
      await press(page, 'Enter');
      expect(await rows.count()).toBe(1);
      await press(page, 's');
      await page.getByText('Nenhum produto ainda.').waitFor();
    } finally {
      await page.close();
    }

    const db = ctx.database.current;
    const sales = db.prepare('SELECT id, total_cents, change_cents FROM sales').all();
    expect(sales).toEqual([{ id: 1, total_cents: 1725, change_cents: 775 }]);
    const payments = db
      .prepare('SELECT method, amount_cents, tendered_cents FROM sale_payments ORDER BY id')
      .all();
    expect(payments).toEqual([
      { method: 'pix', amount_cents: 500, tendered_cents: 500 },
      { method: 'cash', amount_cents: 1225, tendered_cents: 2000 },
    ]);
    const created = db
      .prepare("SELECT name, price_cents FROM products WHERE name = 'Bala de Morango'")
      .get();
    expect(created).toEqual({ name: 'Bala de Morango', price_cents: 50 });
  }, 120_000);

  it('código que o servidor conhece não abre cadastro novo: desativado avisa, recém-cadastrado entra', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', '2580');
    const db = ctx.database.current;
    openCash(db, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, ctx.clock.time);
    // Saiu de linha antes de a tela abrir: o catálogo da venda só traz os ativos.
    createProduct(
      db,
      {
        name: 'Biscoito Antigo',
        categoryId: null,
        priceCents: 550,
        refCost: 30_000,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        active: false,
        codes: [{ code: 'BISC1', factorMilli: 1000 }],
      },
      SYSTEM_ACTOR,
      ctx.clock.time,
    );
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });

    const page = await edge.newPage();
    try {
      await enterWithPin(page, address, 'Loja', '2580');
      await openArea(page, 'Vender');
      await page.getByLabel('Código do produto').waitFor();
      // Desativado: nenhum cadastro novo (o servidor recusaria "já é do produto…" depois de
      // digitado); a janela fecha e o aviso fica na barra da venda, onde um Enter da leitura
      // seguinte não o apaga sem ser lido. Abrir o cadastro rápido já exige o
      // catálogo da tela carregado: o produto do passo seguinte nasce depois dele.
      await scan(page, 'BISC1');
      const dialog = page.getByRole('dialog', { name: 'Cadastro rápido' });
      const warning = page.locator('.sale-main [role=alert]');
      await expect
        .poll(() => warning.innerText(), { timeout: 5_000 })
        .toContain('Biscoito Antigo está fora de linha');
      await expect.poll(() => dialog.count(), { timeout: 5_000 }).toBe(0);

      // Ativo, cadastrado (em outro PC) depois que a tela carregou o catálogo, que só se
      // atualiza a cada minuto: o servidor confirma e o produto entra na venda direto.
      product(ctx, 'Gelo 5kg', 1500, [{ code: 'GELO', factorMilli: 1000 }], 10);
      const asked = page.waitForRequest((request) =>
        request.url().endsWith('/api/products/by-code/GELO'),
      );
      await scan(page, 'GELO');
      await asked;
      const rows = page.locator('.sale-cart tbody tr');
      await expect.poll(() => rows.count(), { timeout: 5_000 }).toBe(1);
      await expect.poll(() => rows.nth(0).innerText(), { timeout: 5_000 }).toContain('Gelo 5kg');
      await expect.poll(() => dialog.count(), { timeout: 5_000 }).toBe(0);

      // Servidor lento e a pessoa já digitando o nome: a resposta não fecha a janela (o
      // resto da digitação iria para o campo da leitura); só avisa de quem é o código.
      product(ctx, 'Picolé de Limão', 600, [{ code: 'PICO1', factorMilli: 1000 }], 5);
      await page.route('**/api/products/by-code/PICO1', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await route.continue();
      });
      await scan(page, 'PICO1');
      await dialog.waitFor();
      await page.keyboard.type('Picol');
      await expect
        .poll(() => dialog.innerText(), { timeout: 5_000 })
        .toContain('já é de Picolé de Limão');
      expect(await dialog.getByLabel('Nome').inputValue()).toBe('Picol');
      // O Enter da leitura seguinte não apaga o aviso sem ele ser lido.
      await press(page, 'Enter');
      await page.waitForTimeout(300);
      expect(await dialog.innerText()).toContain('já é de Picolé de Limão');
      expect(await dialog.innerText()).not.toContain('Digite o preço');
      await press(page, 'Escape');
      await expect.poll(() => dialog.count(), { timeout: 5_000 }).toBe(0);
      expect(await rows.count()).toBe(1);
    } finally {
      await page.close();
    }
    expect(db.prepare('SELECT count(*) AS n FROM products').get()).toEqual({ n: 3 });
  }, 120_000);

  it('cadastro rápido salvo e cancelado com o servidor lento não entra na venda depois', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', '2580');
    openCash(ctx.database.current, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, ctx.clock.time);
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });

    const page = await edge.newPage();
    try {
      await enterWithPin(page, address, 'Loja', '2580');
      await openArea(page, 'Vender');
      await page.getByLabel('Código do produto').waitFor();
      // O cadastro demora no servidor: a pessoa salva (Enter) e desiste (Esc) antes da resposta.
      await page.route('**/api/products', async (route) => {
        if (route.request().method() === 'POST') {
          await new Promise((resolve) => setTimeout(resolve, 1_500));
        }
        await route.continue();
      });
      const created = page.waitForResponse(
        (response) =>
          response.url().endsWith('/api/products') && response.request().method() === 'POST',
      );
      await scan(page, 'NOVO1');
      const dialog = page.getByRole('dialog', { name: 'Cadastro rápido' });
      await dialog.waitFor();
      await page.keyboard.type('Bala Nova', { delay: 70 }); // sem a pausa, é o leitor
      await press(page, 'Tab');
      await page.keyboard.type('1,00');
      await press(page, 'Enter', 'Escape');
      await expect.poll(() => dialog.count(), { timeout: 5_000 }).toBe(0);
      await created;
      // A resposta chegou com a janela já fechada: nada entra na venda sem ninguém pedir.
      await page.waitForTimeout(500);
      expect(await page.locator('.sale-cart tbody tr').count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 120_000);
});
