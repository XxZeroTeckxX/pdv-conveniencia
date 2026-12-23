// Cadastro de produto e de combo no Edge do Windows, com os tropeços do dia a dia: dois
// computadores no mesmo produto, resposta perdida, sair sem salvar, sessão que cai no meio e o
// leitor depois de um botão.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { createCategory } from '../src/products/categories.ts';
import { createProduct, getProduct, updateProduct } from '../src/products/products.ts';
import { createCombo, listPromotions } from '../src/promotions/promotions.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, newTab, openArea, readBarcode, useEdge } from './helpers/edge.ts';

const PIN = '2580';
const COCA = '7894900011517';
const FANTA = '7894900031515';

const edge = useEdge();

interface Store {
  ctx: AuthApp;
  address: string;
  page: Page;
}

function add(ctx: AuthApp, name: string, code: string | null, priceCents = 650): number {
  return createProduct(
    ctx.database.current,
    {
      name,
      categoryId: null,
      priceCents,
      refCost: 0,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes: code === null ? [] : [{ code, factorMilli: 1000 }],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  ).id;
}

/** O relógio anda: a hora da última mudança é o que diz que o produto mudou. */
function later(ctx: AuthApp, minutes = 1): Date {
  ctx.clock.time = new Date(ctx.clock.time.getTime() + minutes * 60_000);
  return ctx.clock.time;
}

/** O monitor da loja é pequeno: o que fica embaixo da tela ninguém vê. */
const SMALL = { width: 1024, height: 768 };

async function withStore(
  run: (store: Store) => Promise<void>,
  viewport?: typeof SMALL,
): Promise<void> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage(viewport);
  try {
    await enterWithPin(page, address, 'Loja', PIN);
    await run({ ctx, address, page });
  } finally {
    await page.close();
  }
}

const save = (page: Page): Promise<void> =>
  page.getByRole('button', { name: 'Salvar', exact: true }).click();
const leaving = (page: Page) => page.getByRole('dialog', { name: 'Sair sem salvar?' });

/** A gravação chega ao servidor, e a resposta se perde no caminho (só na 1ª vez). */
async function loseFirstReply(page: Page, pattern: string): Promise<void> {
  let lost = false;
  await page.route(pattern, async (route) => {
    if (lost || route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    lost = true;
    await route.fetch();
    await route.abort('connectionreset');
  });
}

describe('dois computadores no mesmo cadastro (Edge)', () => {
  it('produto: uma mudança não desfaz a outra, e a mesma coisa nos dois a pessoa confere', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const id = add(ctx, 'Coca-Cola Lata', COCA);
      const url = `${address}/produtos/${String(id)}`;
      await page.goto(url);
      await page.getByLabel('Nome', { exact: true }).fill('Coca-Cola Lata 350ml');
      const other = await newTab(page, url);
      later(ctx);
      await other.getByLabel('Preço de venda (R$)').fill('8');
      await save(other);
      await other.getByText('Salvo.', { exact: true }).waitFor();

      later(ctx);
      await save(page);
      await page
        .getByText('Salvo. Com esta tela aberta, também mudou: preço (agora R$ 8,00).')
        .waitFor();
      expect(await page.getByLabel('Preço de venda (R$)').inputValue()).toBe('8,00');
      const now = () => getProduct(ctx.database.current, id);
      expect(now()).toMatchObject({ name: 'Coca-Cola Lata 350ml', priceCents: 800 });

      // O preço, nos dois: fica o digitado aqui, com o gravado escrito, até a pessoa decidir.
      later(ctx);
      await other.reload();
      await other.getByLabel('Preço de venda (R$)').fill('8,50');
      await save(other);
      await other.getByText('Salvo.', { exact: true }).waitFor();
      later(ctx);
      await page.getByLabel('Preço de venda (R$)').fill('9');
      await save(page);
      await page
        .getByText('este produto mudou em outro lugar: preço (agora R$ 8,50). Confira o que você')
        .waitFor();
      expect(await page.getByLabel('Preço de venda (R$)').inputValue()).toBe('9');
      expect(now()).toMatchObject({ priceCents: 850 });
      await save(page);
      await page.getByText('Salvo.', { exact: true }).waitFor();
      expect(now()).toMatchObject({ name: 'Coca-Cola Lata 350ml', priceCents: 900 });
    });
  }, 120_000);

  it('combo: tirar de uso num computador não volta atrás no outro', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const coca = add(ctx, 'Coca-Cola Lata', COCA);
      const db = ctx.database.current;
      const combo = createCombo(
        db,
        { name: '2 Cocas', priceCents: 1200, groups: [{ qtyMilli: 2000, productIds: [coca] }] },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
      const url = `${address}/combos/${String(combo.id)}`;
      await page.goto(url);
      await page.getByLabel('Preço do combo (R$)').fill('11');
      const other = await newTab(page, url);
      later(ctx);
      await other.getByLabel('Está valendo').click();
      await save(other);
      await other.getByText('Combo 2 Cocas salvo.').waitFor();
      later(ctx);
      await save(page);
      await page
        .getByText(
          'Combo 2 Cocas salvo. Com esta tela aberta, também mudou: não está mais valendo.',
        )
        .waitFor();
      expect(listPromotions(db)).toMatchObject([{ priceCents: 1100, active: false }]);
    });
  }, 120_000);

  it('a lista aberta fica em dia sozinha, sem perder a busca', async () => {
    await withStore(async ({ ctx, page }) => {
      const id = add(ctx, 'Coca-Cola Lata', COCA);
      add(ctx, 'Fanta Laranja', FANTA);
      await openArea(page, 'Produtos');
      await page.getByRole('searchbox', { name: 'Buscar produto' }).fill('coca');
      const row = page.getByRole('row', { name: /Coca-Cola/ });
      await page.getByRole('row', { name: /Fanta/ }).waitFor({ state: 'detached' });
      await row.getByText('6,50').waitFor();
      const db = ctx.database.current;
      const product = getProduct(db, id);
      if (product === null) throw new Error('sem produto');
      updateProduct(db, id, { ...product, priceCents: 725 }, SYSTEM_ACTOR, later(ctx));
      await page.waitForTimeout(2100);
      await page.evaluate("window.dispatchEvent(new Event('focus'))");
      await row.getByText('7,25').waitFor();
      expect(await page.getByRole('row').count()).toBe(2); // o cabeçalho e a Coca
    });
  }, 120_000);
});

describe('resposta perdida no cadastro (Edge)', () => {
  it('salvar de novo não cria o produto nem o combo em dobro', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const db = ctx.database.current;
      const names = (): string[] =>
        (db.prepare('SELECT name FROM products ORDER BY id').all() as { name: string }[]).map(
          (row) => row.name,
        );
      await loseFirstReply(page, '**/api/products');
      await page.goto(`${address}/produtos/novo`);
      await page.getByLabel('Nome', { exact: true }).fill('Gelo 5kg');
      await page.getByLabel('Preço de venda (R$)').fill('15');
      await save(page);
      await page.getByRole('alert').waitFor();
      expect(names()).toEqual(['Gelo 5kg']);
      later(ctx);
      await save(page);
      await page.getByText('Gelo 5kg cadastrado.').waitFor();
      expect(names()).toEqual(['Gelo 5kg']);

      await loseFirstReply(page, '**/api/promotions');
      await page.goto(`${address}/combos/novo`);
      await page.getByLabel('Nome', { exact: true }).fill('2 gelos');
      await page.getByLabel('Preço do combo (R$)').fill('25');
      await page.getByLabel('Quantidade do item 1').fill('2');
      await page.getByPlaceholder('Passe o leitor ou digite o nome e Enter').fill('gelo');
      await page.keyboard.press('Enter');
      await page.getByRole('button', { name: /Gelo 5kg/ }).click();
      await save(page);
      await page.getByRole('alert').waitFor();
      later(ctx);
      await save(page);
      await page.getByText('Combo 2 gelos salvo.').waitFor();
      expect(listPromotions(db)).toHaveLength(1);
    });
  }, 120_000);
});

describe('sair sem salvar (Edge)', () => {
  it('pergunta no menu, no Voltar e no voltar do navegador; sem mudança, não pergunta', async () => {
    await withStore(async ({ ctx, page }) => {
      add(ctx, 'Coca-Cola Lata', COCA);
      await openArea(page, 'Produtos');
      await page.getByRole('link', { name: 'Coca-Cola Lata' }).click();
      const price = page.getByLabel('Preço de venda (R$)');
      await price.fill('9');
      await openArea(page, 'Caixa');
      await leaving(page).getByRole('button', { name: 'Continuar aqui' }).click();
      expect(await price.inputValue()).toBe('9');
      await page.evaluate('window.history.back()');
      await leaving(page).waitFor();
      await page.keyboard.press('Escape');
      await leaving(page).waitFor({ state: 'detached' });
      expect(await price.inputValue()).toBe('9');
      // Recarregar ou fechar a aba: quem pergunta é o navegador.
      const asks = (): Promise<unknown> =>
        page.evaluate("!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))");
      expect(await asks()).toBe(true);
      // De volta ao que era, não há o que salvar.
      await price.fill('6,5');
      expect(await asks()).toBe(false);
      await page.getByRole('button', { name: 'Voltar' }).click();
      await page.getByRole('heading', { name: 'Produtos' }).waitFor();

      await page.getByRole('link', { name: 'Combos' }).click();
      await page.getByRole('link', { name: 'Novo combo' }).click();
      await page.getByLabel('Nome', { exact: true }).fill('Dupla');
      await openArea(page, 'Produtos');
      await leaving(page).getByRole('button', { name: 'Sair sem salvar' }).click();
      await page.getByRole('heading', { name: 'Produtos' }).waitFor();
      expect(await leaving(page).count()).toBe(0);
    });
  }, 120_000);

  it('a sessão que cai no meio devolve a tela como estava, e o que não foi salvo é avisado', async () => {
    await withStore(async ({ ctx, page }) => {
      const id = add(ctx, 'Coca-Cola Lata', COCA);
      await openArea(page, 'Produtos');
      await page.getByRole('link', { name: 'Coca-Cola Lata' }).click();
      await page.getByLabel('Nome', { exact: true }).fill('Coca-Cola Lata 350ml');
      await page.context().clearCookies();
      await save(page);
      await page
        .getByText('A sessão terminou antes de salvar. Entre e salve de novo: a tela está como')
        .waitFor();
      // Atrás do PIN, nada aparece nem recebe a leitura.
      expect(await page.getByRole('navigation', { name: 'Menu' }).isVisible()).toBe(false);
      expect(await page.getByLabel('Nome', { exact: true }).isVisible()).toBe(false);
      await readBarcode(page, FANTA);
      // Logo atrás da leitura, os números ainda contam como sobra dela.
      await page.waitForTimeout(1000);
      await page.keyboard.type(PIN, { delay: 70 });
      await page.getByLabel('Nome', { exact: true }).waitFor();
      expect(await page.getByLabel('Nome', { exact: true }).inputValue()).toBe(
        'Coca-Cola Lata 350ml',
      );
      expect(await page.getByLabel('Código', { exact: true }).count()).toBe(1);
      later(ctx);
      await save(page);
      await page.getByText('Salvo.', { exact: true }).waitFor();
      expect(getProduct(ctx.database.current, id)?.name).toBe('Coca-Cola Lata 350ml');

      // Sem nada por salvar, a sessão caída volta para a tela como ela está gravada.
      await page.context().clearCookies();
      await openArea(page, 'Produtos');
      await page.getByText('Digite o PIN para entrar.').waitFor();
      await page.keyboard.type(PIN, { delay: 70 });
      await page.getByRole('link', { name: 'Coca-Cola Lata 350ml' }).waitFor();
    });
  }, 120_000);
});

/** O campo com o cursor, pelo texto do rótulo ou do próprio botão. */
const focused = (page: Page): Promise<unknown> =>
  page.evaluate(
    '(document.activeElement.labels?.[0] ?? document.activeElement).textContent.trim()',
  );

const type = (page: Page, text: string): Promise<void> => page.keyboard.type(text, { delay: 70 });

describe('leitor e teclado no cadastro (Edge)', () => {
  it('o código lido na página do produto aparece e pede as unidades; o de outro abre o outro', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const coca = add(ctx, 'Coca-Cola Lata', COCA, 450);
      const fanta = add(ctx, 'Fanta Laranja', FANTA);
      const PACK = '1000000000009'; // vem antes do código da lata
      await page.goto(`${address}/produtos/${String(coca)}`);
      const price = page.getByLabel('Preço de venda (R$)');
      await price.fill('4,60');
      await save(page);
      await page.getByText('Salvo.', { exact: true }).waitFor();

      await readBarcode(page, PACK);
      await page.getByText(`Código novo neste produto: ${PACK}.`).waitFor();
      const units = page.getByLabel('Unidades').nth(1);
      const box = await units.boundingBox();
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan(SMALL.height);
      expect(await focused(page)).toBe('Unidades');
      expect(await units.inputValue()).toBe('');
      await save(page);
      await page.getByText(`Código ${PACK}: digite quantas unidades ele tem.`).waitFor();
      expect(getProduct(ctx.database.current, coca)?.codes).toHaveLength(1);

      // Um produto por vez: com algo por salvar, o código do outro só avisa.
      await readBarcode(page, FANTA);
      await page.getByText(`${FANTA} é de Fanta Laranja. Salve este produto`).waitFor();
      await units.click();
      await type(page, '12');
      await page.keyboard.press('Enter');
      later(ctx);
      await page.keyboard.press('Enter');
      await page.getByText('Salvo.', { exact: true }).waitFor();
      expect(getProduct(ctx.database.current, coca)?.codes).toMatchObject([
        { code: COCA, factorMilli: 1000 },
        { code: PACK, factorMilli: 12_000 },
      ]);

      await readBarcode(page, COCA);
      await page.getByText(`O código ${COCA} já está neste produto.`).waitFor();
      await readBarcode(page, 'HTTPS://QR.EXEMPLO.COM.BR/A1B2');
      await page.getByText('Era o QR Code da embalagem. Passe o código de barras.').waitFor();
      await readBarcode(page, FANTA);
      await page.getByRole('heading', { name: 'Fanta Laranja' }).waitFor();
      expect(page.url()).toContain(`/produtos/${String(fanta)}`);
      expect(await page.getByText('Era o QR Code').count()).toBe(0);
    }, SMALL);
  }, 120_000);

  it('salvo, a linha do código fica onde estava', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const id = add(ctx, 'Coca-Cola Lata', COCA);
      await page.goto(`${address}/produtos/${String(id)}`);
      await page.getByRole('button', { name: 'Adicionar código' }).click();
      await type(page, '15'); // o servidor devolve este antes do código da lata
      await page.getByLabel('Unidades').nth(1).fill('1');
      later(ctx);
      await save(page);
      await page.getByText('Salvo.', { exact: true }).waitFor();
      const codes = page.getByLabel('Código', { exact: true });
      expect(await codes.first().inputValue()).toBe(COCA);
      expect(await codes.nth(1).inputValue()).toBe('15');
    }, SMALL);
  }, 120_000);

  it('o Tab das Unidades vai para o nome da embalagem, e não para "Tirar"', async () => {
    await withStore(async ({ address, page }) => {
      await page.goto(`${address}/produtos/novo?codigo=${COCA}`);
      await page.getByRole('button', { name: 'Adicionar código' }).click();
      await type(page, 'FARDO');
      await page.getByLabel('Unidades').nth(1).fill('12');
      await page.keyboard.press('Tab');
      await type(page, 'Fardo 12');
      expect(await page.getByLabel('Código', { exact: true }).count()).toBe(2);
      expect(await page.getByLabel('Nome da embalagem').inputValue()).toBe('Fardo 12');
      // "Tirar" continua ao lado das Unidades.
      const units = await page.getByLabel('Unidades').nth(1).boundingBox();
      const remove = await page.getByRole('button', { name: 'Tirar o código FARDO' }).boundingBox();
      expect(Math.abs((units?.y ?? 0) - (remove?.y ?? 99))).toBeLessThan(12);
      expect(remove?.x ?? 0).toBeGreaterThan(units?.x ?? 0);
    }, SMALL);
  }, 120_000);

  it('o Enter vai ao campo que falta, e o erro leva o cursor até ele', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const next = (): Promise<void> => page.keyboard.press('Enter');
      await page.goto(`${address}/produtos/novo?codigo=${COCA}`);
      await page.getByLabel('Nome', { exact: true }).waitFor();
      await type(page, 'Bala 7 Belo');
      await next();
      await type(page, '0,25');
      await next();
      await type(page, '0,10');
      await next();
      expect(await focused(page)).toBe('Salvar');
      const price = page.getByLabel('Preço de venda (R$)');
      await price.fill('0,255');
      await page.evaluate('window.scrollTo(0, 9999)');
      await save(page);
      await page.getByText('Não entendi o preço "0,255". Ex.: 12,50.').waitFor();
      expect(await focused(page)).toContain('Preço de venda');
      // À vista, e não atrás do cabeçalho que fica parado no alto.
      const head = await page.locator('.page-head').boundingBox();
      const top = (await price.boundingBox())?.y ?? 0;
      expect(top).toBeGreaterThan((head?.y ?? 0) + (head?.height ?? 0));
      await type(page, '0,25');
      await next();
      await next();
      await page.getByText('Bala 7 Belo cadastrado.').waitFor();
      expect(getProduct(ctx.database.current, 1)).toMatchObject({
        name: 'Bala 7 Belo',
        priceCents: 25,
        refCost: 1000,
      });

      await page.goto(`${address}/combos/novo`);
      await page.getByLabel('Nome', { exact: true }).waitFor();
      await type(page, '5 balas');
      await next();
      await type(page, '1');
      await next();
      expect(await focused(page)).toBe('Produto');
      await type(page, 'bala');
      await next();
      await page.getByRole('button', { name: /Bala 7 Belo/ }).click();
      await page.getByLabel('Quantidade do item 1').fill('1000');
      await save(page);
      await page.getByText('Item 1: a quantidade vai de 1 a 99.').waitFor();
      expect(await focused(page)).toBe('Quantidade');
      await type(page, '5');
      await next();
      await page.getByText('Combo 5 balas salvo.').waitFor();
    }, SMALL);
  }, 120_000);

  it('combo: a resposta do segundo item aparece na tela', async () => {
    await withStore(async ({ ctx, address, page }) => {
      add(ctx, 'Coca-Cola Lata', COCA);
      for (let index = 1; index <= 12; index += 1) add(ctx, `Guaraná ${String(index)}`, null);
      await page.goto(`${address}/combos/novo`);
      await page.getByLabel('Nome', { exact: true }).waitFor();
      await readBarcode(page, COCA);
      await page.getByText('Coca-Cola Lata').first().waitFor();
      await page.getByRole('button', { name: 'Adicionar item' }).click();
      await type(page, 'guaran');
      await page.keyboard.press('Enter');
      const last = page.getByRole('button', { name: /Guaraná 12/ });
      await last.waitFor();
      await expect
        .poll(async () => {
          const box = await last.boundingBox();
          return (box?.y ?? 9999) + (box?.height ?? 0);
        })
        .toBeLessThanOrEqual(SMALL.height);
    }, SMALL);
  }, 120_000);

  it('"Adicionar código" e "Adicionar item" levam o cursor, e a leitura entra', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const id = add(ctx, 'Coca-Cola Lata', null);
      add(ctx, 'Fanta Laranja', FANTA);
      await page.goto(`${address}/produtos/${String(id)}`);
      await page.getByRole('button', { name: 'Adicionar código' }).click();
      const codes = page.getByLabel('Código', { exact: true });
      expect(await codes.count()).toBe(1);
      expect(await page.evaluate("document.activeElement.getAttribute('aria-label')")).toBe(
        'Código',
      );
      // A linha vazia é a que vale: o botão não cria outra.
      await page.getByRole('button', { name: 'Adicionar código' }).click();
      expect(await codes.count()).toBe(1);
      await readBarcode(page, COCA);
      await expect.poll(() => codes.first().inputValue(), { timeout: 5000 }).toBe(COCA);
      expect(await codes.count()).toBe(1);

      // Embalagem sem o código não some calada; depois de corrigir, o erro sai.
      await page.getByRole('button', { name: 'Adicionar código' }).click();
      await page.getByLabel('Unidades').nth(1).fill('6');
      await save(page);
      const problem = page.getByText(
        'Falta o código da embalagem de 6 unidades: passe o leitor nela, ou tire a linha.',
      );
      await problem.waitFor();
      await codes.nth(1).fill('FARDO6');
      await problem.waitFor({ state: 'detached' });
      later(ctx);
      await save(page);
      await page.getByText('Salvo.', { exact: true }).waitFor();
      expect(getProduct(ctx.database.current, id)?.codes).toMatchObject([
        { code: COCA, factorMilli: 1000 },
        { code: 'FARDO6', factorMilli: 6000 },
      ]);

      await page.goto(`${address}/combos/novo`);
      await page.getByLabel('Nome', { exact: true }).fill('Coca com Fanta');
      await readBarcode(page, COCA);
      await page.getByText('Coca-Cola Lata').first().waitFor();
      await page.getByRole('button', { name: 'Adicionar item' }).click();
      await readBarcode(page, FANTA);
      await page.getByText('Fanta Laranja').first().waitFor();
      await page.getByLabel('Preço do combo (R$)').fill('10');
      await save(page);
      await page.getByText('Combo Coca com Fanta salvo.').waitFor();
      expect(listPromotions(ctx.database.current)[0]?.groups).toMatchObject([
        { products: [{ name: 'Coca-Cola Lata' }] },
        { products: [{ name: 'Fanta Laranja' }] },
      ]);
    });
  }, 120_000);

  it('busca: Enter com um nome não reclama de código, e o código com espaços abre', async () => {
    await withStore(async ({ ctx, page }) => {
      const coca = add(ctx, 'Coca-Cola Lata', COCA);
      const db = ctx.database.current;
      const category = createCategory(db, { name: 'Refrescos' }, SYSTEM_ACTOR, ctx.clock.time);
      const old = add(ctx, 'Coca Antiga', null);
      db.prepare('UPDATE products SET category_id = ?').run(category.id);
      db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(old);
      await openArea(page, 'Produtos');
      const search = page.getByRole('searchbox', { name: 'Buscar produto' });
      await search.fill('coca');
      await page.keyboard.press('Enter');
      await page.getByRole('row', { name: /Coca Antiga/ }).waitFor();
      await page.waitForTimeout(500);
      expect(await page.getByText('Nenhum produto').count()).toBe(0);

      // Clicar em Produtos no menu começa de novo: o texto sai junto com o filtro.
      await openArea(page, 'Produtos');
      await expect.poll(() => search.inputValue(), { timeout: 5000 }).toBe('');

      await search.fill('7 894900 011517');
      await page.keyboard.press('Enter');
      await page.getByRole('heading', { name: 'Coca-Cola Lata' }).waitFor();
      expect(page.url()).toContain(`/produtos/${String(coca)}`);

      await openArea(page, 'Produtos');
      await page.getByRole('link', { name: 'Categorias' }).click();
      await page.getByRole('link', { name: '1 produto', exact: true }).click();
      await page.getByRole('row', { name: /Coca-Cola Lata/ }).waitFor();
      expect(await page.getByRole('row').count()).toBe(2);
    });
  }, 120_000);

  it('a busca do combo mostra 30 e diz quando há mais', async () => {
    await withStore(async ({ ctx, address, page }) => {
      for (let index = 1; index <= 32; index += 1) add(ctx, `Picolé ${String(index)}`, null);
      await page.goto(`${address}/combos/novo`);
      await page.getByPlaceholder('Passe o leitor ou digite o nome e Enter').fill('picolé');
      await page.keyboard.press('Enter');
      await page
        .getByText('Há 32 com esse nome, e aparecem os 30 primeiros. Digite mais um pedaço.')
        .waitFor();
      expect(await page.getByRole('button', { name: /^Picolé/ }).count()).toBe(30);
    });
  }, 120_000);
});
