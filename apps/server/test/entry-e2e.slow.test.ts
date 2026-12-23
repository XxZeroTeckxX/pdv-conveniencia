// Entrada de mercadoria de ponta a ponta, no Edge do Windows dirigido pelo playwright-core,
// como o teste da venda.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { createProduct } from '../src/products/products.ts';
import { listEntries } from '../src/stock/entries.ts';
import { insertMovement, productLedger } from '../src/stock/ledger.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, openArea, readBarcode, useEdge } from './helpers/edge.ts';

const PIN = '2580';

const edge = useEdge();

const LATA = '7891000100103';
const SUCO = '7896004000015';
const SEM_CADASTRO = '7899999999999';

/** Só a pessoa e os produtos, com a tela Entrada aberta. */
async function openEntry(
  products: readonly [name: string, code: string, tracksExpiry?: boolean][],
) {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const ids = products.map(([name, code, tracksExpiry]) => product(ctx, name, code, tracksExpiry));
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage();
  await enterWithPin(page, address, 'Loja', PIN);
  await openArea(page, 'Entrada');
  await page.getByPlaceholder('Passe o produto ou o fardo no leitor').waitFor();
  return { ctx, ids, address, page };
}

/** Segura os pedidos do endereço até `release()`. */
async function hold(page: Page, address: string): Promise<() => void> {
  let release: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(address, async (route) => {
    await wait;
    await route.continue();
  });
  return release;
}

function product(ctx: AuthApp, name: string, code: string, tracksExpiry = false): number {
  return createProduct(
    ctx.database.current,
    {
      name,
      categoryId: null,
      priceCents: 3000,
      refCost: 30_000,
      minStockMilli: 0,
      tracksExpiry,
      expiryAlertDays: null,
      codes: [{ code, factorMilli: 1000 }],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  ).id;
}

/** O que cada linha da entrada mostra nos campos: quantidade, custo de cada, total, validade. */
function typedLines(page: Page): Promise<string[]> {
  return page.evaluate(`Array.from(document.querySelectorAll('.entry-lines tbody tr'), (row) =>
    Array.from(row.querySelectorAll('input'), (input) => input.value).join(' | '))`);
}

/** A linha (a partir de 1) está inteira à vista? */
function lineInView(page: Page, line: number): Promise<boolean> {
  return page.evaluate(`(() => {
    const row = document.querySelectorAll('.entry-lines tbody tr')[${String(line - 1)}];
    const box = row.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= document.documentElement.clientHeight;
  })()`);
}

/** Digita como gente: 8 teclas sem intervalo e Enter seriam o leitor de código. */
const type = (page: Page, text: string): Promise<void> => page.keyboard.type(text, { delay: 70 });

const saveEntry = (page: Page): Promise<void> =>
  page.getByRole('button', { name: 'Colocar no estoque' }).click();

const missedCard = (page: Page) => page.getByRole('region', { name: 'Não entraram' });

/** O campo com o cursor: "Validade" da linha 9 → "9 Validade"; o do leitor → "leitor". */
function cursor(page: Page): Promise<string> {
  return page.evaluate(`(() => {
    const field = document.activeElement;
    const rows = Array.from(document.querySelectorAll('.entry-lines tbody tr'));
    const row = rows.indexOf(field.closest('tr'));
    if (field.classList.contains('scan-input')) return 'leitor';
    return (row === -1 ? '' : String(row + 1) + ' ') + (field.getAttribute('aria-label') ?? field.tagName);
  })()`);
}

describe('entrada de mercadoria (Edge)', () => {
  it('nome de produto fora de linha avisa em vez de mandar cadastrar de novo', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    const antigo = product(ctx, 'Biscoito Antigo', 'BISC1');
    ctx.database.current.prepare('UPDATE products SET active = 0 WHERE id = ?').run(antigo);
    product(ctx, 'Bala de Morango', 'BALA1');
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });

    const page = await edge.newPage();
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      await page.goto(`${address}/entrada`);
      const scan = page.getByPlaceholder('Passe o produto ou o fardo no leitor');
      await scan.waitFor();

      // Pelo nome: o produto existe, só está fora de linha. "Cadastre-o primeiro" levaria a
      // um segundo cadastro com o mesmo nome (o servidor não proíbe nomes repetidos).
      await scan.fill('biscoito');
      await scan.press('Enter');
      const main = page.locator('main');
      await expect
        .poll(() => main.innerText(), { timeout: 5_000 })
        .toContain('Biscoito Antigo está fora de linha');
      // A palavra pode ser de um produto novo ("biscoito" recheado, ainda sem cadastro): a
      // mensagem dá as duas saídas.
      expect(await main.innerText()).toContain(
        'desmarque "Fora de linha" na tela Produtos antes de receber. Se for outro produto, ' +
          'cadastre-o.',
      );

      // Nome que não existe de jeito nenhum: continua mandando cadastrar.
      await scan.fill('chiclete');
      await scan.press('Enter');
      await expect
        .poll(() => main.innerText(), { timeout: 5_000 })
        .toContain('Nenhum produto com "chiclete". Cadastre-o e volte');
    } finally {
      await page.close();
    }
  }, 120_000);

  it('a resposta que se perde não põe a mercadoria duas vezes no estoque', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    const agua = product(ctx, 'Água Mineral', 'AGUA1');
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage();
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      await openArea(page, 'Entrada');
      // O primeiro pedido chega ao servidor e é gravado; a resposta não volta.
      let sent = 0;
      await page.route('**/api/stock/entries', async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        sent += 1;
        if (sent > 1) return route.continue();
        await route.fetch();
        return route.abort('connectionreset');
      });
      await page.getByPlaceholder('Passe o produto ou o fardo no leitor').fill('AGUA1');
      await page.keyboard.press('Enter');
      await page.getByLabel('Quantidade').fill('24');
      await page.getByLabel('Custo de cada').fill('1,50');
      const save = page.getByRole('button', { name: 'Colocar no estoque' });
      await save.click();
      await page.getByText('Tente de novo').waitFor();
      await save.click();
      await page.getByText('Mercadoria no estoque.').waitFor();
      expect(sent).toBe(2);
      expect(listEntries(ctx.database.current)).toHaveLength(1);
      expect(productLedger(ctx.database.current, agua).totalQtyMilli).toBe(24_000);

      // O aviso é desta vez só: no F5 e ao voltar, a tela não repete.
      await page.reload();
      await page.getByText('Água Mineral').waitFor();
      expect(await page.getByText('Mercadoria no estoque.').count()).toBe(0);
      // A entrada gravada não fica na tela de receber.
      await openArea(page, 'Entrada');
      await page.getByText('Passe o leitor no primeiro produto que chegou.').waitFor();
    } finally {
      await page.close();
    }
  }, 120_000);

  it('a entrada pela metade espera: cadastro, F5 e sessão que cai', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    product(ctx, 'Água Mineral', 'AGUA1');
    product(ctx, 'Iogurte', 'IOGU1', true);
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage();
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      await openArea(page, 'Entrada');
      const scan = page.getByPlaceholder('Passe o produto ou o fardo no leitor');
      for (const code of ['AGUA1', 'IOGU1']) {
        await scan.fill(code);
        await scan.press('Enter');
        await page
          .locator('.entry-lines')
          .getByText(code === 'AGUA1' ? 'Água' : 'Iogurte')
          .waitFor();
      }
      await page.getByLabel('Quantidade').first().fill('12');
      await page.getByLabel('Custo de cada').first().fill('1,50');
      await page.getByLabel('Fornecedor ou nota (opcional)').fill('Distribuidora');
      const typed = ['12 | 1,50 | 18,00', '1 |  |  | '];
      expect(await typedLines(page)).toEqual(typed);

      // Código novo: a própria mensagem leva ao cadastro, e a entrada continua lá.
      await scan.fill('7891000100103');
      await scan.press('Enter');
      await page.getByRole('link', { name: 'Cadastrar produto' }).click();
      await page.getByRole('heading', { name: 'Novo produto' }).waitFor();
      expect(await page.locator('input[value="7891000100103"]').count()).toBe(1);
      await openArea(page, 'Entrada');
      await page.getByText('Continuando a entrada').waitFor();
      expect(await typedLines(page)).toEqual(typed);

      await page.reload();
      await page.getByText('Continuando a entrada').waitFor();
      expect(await typedLines(page)).toEqual(typed);

      // A sessão cai: volta a pedir o PIN, e a entrada segue lá.
      await page.context().clearCookies();
      await page.reload();
      await page.getByLabel('PIN de Loja', { exact: true }).waitFor();
      await page.keyboard.type(PIN);
      await page.getByRole('navigation', { name: 'Menu' }).waitFor();
      await openArea(page, 'Entrada');
      await page.getByText('Continuando a entrada').waitFor();
      expect(await typedLines(page)).toEqual(typed);
      expect(await page.getByLabel('Fornecedor ou nota (opcional)').inputValue()).toBe(
        'Distribuidora',
      );

      // Apagar tudo pergunta antes e começa outra.
      await page.getByRole('button', { name: 'Apagar tudo' }).click();
      await page.getByText('As 2 linhas saem da tela.').waitFor();
      await page.getByRole('dialog').getByRole('button', { name: 'Apagar tudo' }).click();
      await page.getByText('Passe o leitor no primeiro produto que chegou.').waitFor();
      await page.reload();
      await page.getByText('Passe o leitor no primeiro produto que chegou.').waitFor();
    } finally {
      await page.close();
    }
  }, 120_000);

  it('outra validade reparte a linha, sem dobrar o total da nota', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    const iogurte = product(ctx, 'Iogurte', 'IOGU1', true);
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage();
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      await openArea(page, 'Entrada');
      const scan = page.getByPlaceholder('Passe o produto ou o fardo no leitor');
      await scan.fill('IOGU1');
      await scan.press('Enter');
      await page.getByLabel('Quantidade').fill('24');
      await page.getByLabel('Custo de cada').fill('2,50');
      await page.getByLabel('Validade').fill('31/01/2027');
      await page.getByRole('button', { name: 'Outra validade' }).click();
      const dialog = page.getByRole('dialog', { name: 'Outra validade' });
      await dialog.getByLabel('Quantos').fill('24');
      await dialog.getByRole('button', { name: 'Separar' }).click();
      await dialog.getByText('Digite de 1 a 23').waitFor();
      await dialog.getByLabel('Quantos').fill('10');
      await dialog.getByLabel('Validade deles').fill('15/02/2027');
      await page.keyboard.press('Enter');
      await dialog.waitFor({ state: 'detached' });
      expect(await typedLines(page)).toEqual([
        '14 | 2,50 | 35,00 | 31/01/2027',
        '10 | 2,50 | 25,00 | 15/02/2027',
      ]);
      const foot = page.locator('.entry-total');
      expect((await foot.innerText()).replace('\u00a0', ' ')).toBe('2 linhas · Total R$ 60,00');
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      await page.getByText('Mercadoria no estoque.').waitFor();
      const ledger = productLedger(ctx.database.current, iogurte);
      expect(ledger.lots.map((lot) => [lot.expiryDate, lot.qtyMilli, lot.costCents])).toEqual([
        ['2027-01-31', 14_000, 3500],
        ['2027-02-15', 10_000, 2500],
      ]);
    } finally {
      await page.close();
    }
  }, 120_000);

  it('nota comprida: a linha lida aparece, o erro leva até a linha e o Enter anda pelos campos', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    for (let i = 1; i <= 12; i += 1) {
      product(ctx, `Produto ${String(i)}`, `PROD${String(i)}`, i % 2 === 1);
    }
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage({ width: 1280, height: 720 });
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      await openArea(page, 'Entrada');
      const scan = page.getByPlaceholder('Passe o produto ou o fardo no leitor');
      const rows = page.locator('.entry-lines tbody tr');
      for (let i = 1; i <= 12; i += 1) {
        await scan.fill(`PROD${String(i)}`);
        await scan.press('Enter');
        await rows.nth(i - 1).waitFor();
        // Só com o teclado: Enter vazio vai para a quantidade, e o Enter anda até o leitor.
        await expect.poll(() => cursor(page)).toBe('leitor');
        await page.keyboard.press('Enter');
        expect(await cursor(page)).toBe(`${String(i)} Quantidade`);
        await page.keyboard.type('24');
        await page.keyboard.press('Enter');
        expect(await cursor(page)).toBe(`${String(i)} Custo de cada`);
        await page.keyboard.type('1,5');
        await page.keyboard.press('Enter');
        if (i % 2 === 1) {
          expect(await cursor(page)).toBe(`${String(i)} Validade`);
          // (Digitar 10 letras sem intervalo seria o leitor de código.)
          await rows
            .nth(i - 1)
            .getByLabel('Validade')
            .fill(i === 9 ? '31/11/2027' : '30/11/2027');
          await page.keyboard.press('Enter');
        }
        expect(await cursor(page)).toBe('leitor');
      }
      expect(await typedLines(page)).toEqual(
        Array.from({ length: 12 }, (_, i) =>
          i % 2 === 1 ? '24 | 1,5 | 36,00' : `24 | 1,5 | 36,00 | ${i === 8 ? '31' : '30'}/11/2027`,
        ),
      );

      // Linha lida fora da tela: rola até ela.
      await page.evaluate('window.scrollTo(0, 0)');
      await scan.fill('PROD12');
      await scan.press('Enter');
      await expect.poll(() => rows.nth(11).locator('input').first().inputValue()).toBe('25');
      await expect.poll(() => lineInView(page, 12)).toBe(true);

      // 31 de novembro não existe: a mensagem diz a linha, e o cursor vai para a validade dela.
      await page.evaluate('window.scrollTo(0, 0)');
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      await page
        .getByText('Linha 9 (Produto 9): a data "31/11/2027" não existe. Use dd/mm/aaaa.')
        .waitFor();
      expect(await cursor(page)).toBe('9 Validade');
      expect(await lineInView(page, 9)).toBe(true);
      await page.keyboard.type('30/11/2027', { delay: 70 });
      expect(await rows.nth(8).locator('[aria-invalid="true"]').count()).toBe(0);

      // Clicar na quantidade e digitar troca o número, não gruda nele (24 virava 1224).
      await rows.nth(8).getByLabel('Quantidade').click();
      await page.keyboard.type('12');
      expect((await typedLines(page))[8]).toBe('12 | 1,5 | 18,00 | 30/11/2027');
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      await page.getByText('Mercadoria no estoque.').waitFor();
    } finally {
      await page.close();
    }
  }, 120_000);

  it('ler de novo com o cursor na validade digitada curta soma um', async () => {
    const { page } = await openEntry([['Cerveja Lata', LATA, true]]);
    try {
      await readBarcode(page, LATA);
      await page.getByLabel('Custo de cada').fill('2,50');
      await page.getByLabel('Validade').click();
      await page.keyboard.type('30/06/27', { delay: 70 });
      await readBarcode(page, LATA);
      await expect
        .poll(() => typedLines(page), { timeout: 4000 })
        .toEqual(['2 | 2,50 | 5,00 | 30/06/2027']);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('ler com o cursor no total calculado não muda o custo', async () => {
    const { ctx, ids, page } = await openEntry([
      ['Cerveja Lata', LATA],
      ['Suco', SUCO],
    ]);
    try {
      await readBarcode(page, LATA);
      await page.getByLabel('Custo de cada').fill('30,00');
      await page.keyboard.press('Tab');
      expect(await cursor(page)).toBe('1 Total');
      await readBarcode(page, LATA);
      await expect.poll(() => typedLines(page)).toEqual(['2 | 30,00 | 60,00']);
      // Outro produto lido com o cursor lá, e depois a quantidade corrigida.
      await page.getByLabel('Total').click();
      await readBarcode(page, SUCO);
      await expect.poll(() => page.locator('.entry-lines tbody tr').count()).toBe(2);
      await page.getByLabel('Quantidade').first().fill('5');
      expect((await typedLines(page))[0]).toBe('5 | 30,00 | 150,00');
      await page.getByLabel('Custo de cada').last().fill('1');
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      await page.getByText('Mercadoria no estoque.').waitFor();
      const cost = ctx.database.current
        .prepare('SELECT ref_cost FROM products WHERE id = ?')
        .get(ids[0] ?? 0);
      expect(cost).toEqual({ ref_cost: 300_000 });
    } finally {
      await page.close();
    }
  }, 60_000);

  it('enquanto grava, nada muda na entrada, e o que foi lido não se perde', async () => {
    const { ctx, ids, address, page } = await openEntry([
      ['Cerveja Lata', LATA],
      ['Suco', SUCO],
    ]);
    try {
      await readBarcode(page, LATA);
      await page.getByLabel('Custo de cada').fill('2,00');
      const release = await hold(page, '**/api/stock/entries');
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      await readBarcode(page, SUCO);
      const missed = page.getByRole('region', { name: 'Não entraram' });
      await missed.getByText(`${SUCO}: a entrada anterior estava sendo gravada`).waitFor();
      await page.getByLabel('Quantidade').click();
      await page.keyboard.type('5');
      expect(await typedLines(page)).toEqual(['1 | 2,00 | 2,00']);
      release();
      await page.getByText('Mercadoria no estoque.').waitFor();
      expect(productLedger(ctx.database.current, ids[0] ?? 0).totalQtyMilli).toBe(1000);
      // Na entrada seguinte, a leitura entra, e a tela diz de quando ela é.
      await page.goto(`${address}/entrada`);
      await expect.poll(() => typedLines(page)).toEqual(['1 |  | ']);
      expect(await missed.count()).toBe(0);
      await page.getByText('Continuando a entrada que ficou guardada').waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  it('servidor lento: o cursor não sai do custo que está sendo digitado', async () => {
    const { page } = await openEntry([
      ['Cerveja Lata', LATA],
      ['Suco', SUCO],
    ]);
    try {
      await readBarcode(page, LATA);
      await expect.poll(() => typedLines(page)).toEqual(['1 |  | ']);
      const release = await hold(page, '**/api/products/by-code/**');
      await readBarcode(page, SUCO);
      await page.getByLabel('Custo de cada').click();
      await page.keyboard.type('12,');
      release();
      await expect.poll(() => page.locator('.entry-lines tbody tr').count()).toBe(2);
      await page.keyboard.type('50');
      expect(await typedLines(page)).toEqual(['1 | 12,50 | 12,50', '1 |  | ']);
      expect(await cursor(page)).toBe('1 Custo de cada');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('o que o leitor mandou e não entrou fica na tela até resolver', async () => {
    const { ctx, page } = await openEntry([
      ['Cerveja Lata', LATA],
      ['Suco', SUCO],
    ]);
    const rows = page.locator('.entry-lines tbody tr');
    const missed = page.getByRole('region', { name: 'Não entraram' });
    try {
      ctx.database.current.prepare("UPDATE products SET active = 0 WHERE name = 'Suco'").run();
      for (const code of [LATA, SEM_CADASTRO, SUCO, LATA]) await readBarcode(page, code);
      await expect.poll(() => rows.count()).toBe(1);
      await missed.getByText(`Nenhum produto com "${SEM_CADASTRO}"`).waitFor();
      await missed.getByText('Suco está fora de linha').waitFor();
      await expect.poll(() => typedLines(page)).toEqual(['2 |  | ']);
      await page.getByLabel('Custo de cada').fill('2,00');
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      const ask = page.getByRole('dialog', { name: 'Colocar sem o que não entrou?' });
      await ask.getByText(SEM_CADASTRO).waitFor();
      await ask.getByText(`Suco (${SUCO})`).waitFor();
      await ask.getByRole('button', { name: 'Voltar' }).click();
      // Cadastrado agora: entra com um clique, e o aviso dele sai.
      product(ctx, 'Produto Novo', SEM_CADASTRO);
      await missed.getByRole('button', { name: 'Procurar de novo' }).first().click();
      await expect.poll(() => rows.count()).toBe(2);
      expect(await missed.innerText()).not.toContain(SEM_CADASTRO);
      await missed.getByRole('button', { name: `Tirar ${SUCO}` }).click();
      expect(await missed.count()).toBe(0);
      await page.getByLabel('Custo de cada').last().fill('3');
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      await page.getByText('Mercadoria no estoque.').waitFor();
      expect(listEntries(ctx.database.current, { limit: 5 })).toMatchObject([{ lineCount: 2 }]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('o que não entrou aparece com a tela lá embaixo, e cada leitura conta', async () => {
    const { ctx, page } = await openEntry(
      Array.from({ length: 14 }, (_, i) => [`Produto ${String(i + 1)}`, `PROD${String(i + 1)}`]),
    );
    try {
      const scan = page.getByPlaceholder('Passe o produto ou o fardo no leitor');
      for (let i = 1; i <= 14; i += 1) {
        await scan.fill(`PROD${String(i)}`);
        await scan.press('Enter');
        await page
          .locator('.entry-lines tbody tr')
          .nth(i - 1)
          .waitFor();
      }
      await page.getByLabel('Custo de cada').last().click();
      expect(await page.evaluate('window.scrollY > 200')).toBe(true);
      for (let i = 1; i <= 3; i += 1) await readBarcode(page, SEM_CADASTRO);
      const notice = missedCard(page).getByRole('alert');
      await expect.poll(() => notice.innerText()).toContain('Lido 3 vezes.');
      await expect.poll(async () => (await notice.boundingBox())?.y ?? -1).toBeGreaterThan(40);
      product(ctx, 'Energético', SEM_CADASTRO);
      await missedCard(page).getByRole('button', { name: 'Procurar de novo' }).click();
      await expect.poll(async () => (await typedLines(page))[14]).toBe('3 |  | ');
      expect(await missedCard(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('o fornecedor escrito primeiro fica guardado, e "Apagar tudo" tira o aviso velho', async () => {
    const { page } = await openEntry([['Cerveja Lata', LATA]]);
    try {
      const note = page.getByLabel('Fornecedor ou nota (opcional)');
      await note.fill('Ambev, nota 1234');
      await openArea(page, 'Início');
      await openArea(page, 'Entrada');
      await expect.poll(() => note.inputValue()).toBe('Ambev, nota 1234');
      await readBarcode(page, LATA);
      await page.getByLabel('Quantidade').waitFor();
      await page.getByPlaceholder('Passe o produto ou o fardo no leitor').click();
      await type(page, 'xarope');
      await page.keyboard.press('Enter');
      const warning = page.getByText('Nenhum produto com "xarope"');
      await warning.waitFor();
      await page.getByRole('button', { name: 'Apagar tudo' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Apagar tudo' }).click();
      await page.getByText('Passe o leitor no primeiro produto que chegou.').waitFor();
      expect(await warning.count()).toBe(0);
      expect(await note.inputValue()).toBe('');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('quem sai para cadastrar volta com o produto, e "Receber mercadoria" já o traz', async () => {
    const { ids, address, page } = await openEntry([
      ['Cerveja Lata', LATA],
      ['Suco', SUCO],
    ]);
    const register = async (name: string, link = page.locator('main')): Promise<void> => {
      await link.getByRole('link', { name: 'Cadastrar produto' }).click();
      await page.getByLabel('Nome', { exact: true }).fill(name);
      await page.getByLabel('Preço de venda (R$)').fill('9');
      await page.getByRole('button', { name: 'Salvar', exact: true }).click();
      await page.getByText(`${name} cadastrado.`).waitFor();
      expect(new URL(page.url()).pathname).toBe('/entrada');
    };
    const names = (): Promise<string[]> => page.locator('.entry-lines strong').allInnerTexts();
    try {
      await readBarcode(page, LATA);
      await readBarcode(page, SEM_CADASTRO);
      await register('Energético');
      await expect.poll(names).toEqual(['Cerveja Lata', 'Energético']);
      expect(await missedCard(page).count()).toBe(0);

      // Sem código de barras: achado pelo nome, volta do mesmo jeito, e o F5 não o repete.
      await page.getByPlaceholder('Passe o produto ou o fardo no leitor').click();
      await type(page, 'gelo');
      await page.keyboard.press('Enter');
      await register('Gelo 5kg');
      await expect.poll(names).toEqual(['Cerveja Lata', 'Energético', 'Gelo 5kg']);
      await page.reload();
      await page.getByLabel('Quantidade').first().waitFor();
      await page.waitForTimeout(500);
      expect(await names()).toHaveLength(3);

      await page.goto(`${address}/produtos/${String(ids[1])}`);
      await page
        .getByRole('region', { name: 'Em estoque' })
        .getByRole('link', { name: 'Receber mercadoria' })
        .click();
      await expect.poll(names).toEqual(['Cerveja Lata', 'Energético', 'Gelo 5kg', 'Suco']);
      expect(page.url()).toBe(`${address}/entrada`);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('o erro marca o campo certo, em vermelho, e a validade pedida agora recebe o cursor', async () => {
    const { ctx, page } = await openEntry([['Isqueiro', LATA]]);
    try {
      await readBarcode(page, LATA);
      const total = page.getByLabel('Total');
      await total.fill('213,3x');
      await saveEntry(page);
      await page.getByText('Linha 1 (Isqueiro): não entendi o custo "213,3x"').waitFor();
      await expect.poll(() => cursor(page)).toBe('1 Total');
      expect(await total.getAttribute('aria-invalid')).toBe('true');
      const color = (selector: string): Promise<unknown> =>
        page.evaluate(`getComputedStyle(document.querySelector('${selector}')).color`);
      expect(await color('.entry-lines small.negative')).toBe(await color('.form-error'));
      await total.fill('2,10');
      ctx.database.current.prepare('UPDATE products SET tracks_expiry = 1').run();
      await saveEntry(page);
      await page.getByText('confira esta linha').waitFor();
      await expect.poll(() => cursor(page)).toBe('1 Validade');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('"Outra validade" com o Enter fica com o ano inteiro', async () => {
    const { page } = await openEntry([['Cerveja Lata', LATA, true]]);
    try {
      await readBarcode(page, LATA);
      await page.getByLabel('Quantidade').fill('3');
      await page.getByLabel('Validade').fill('30/06/2027');
      await page.getByRole('button', { name: 'Outra validade' }).click();
      const dialog = page.getByRole('dialog', { name: 'Outra validade' });
      await dialog.getByLabel('Quantos').fill('1');
      await dialog.getByLabel('Validade deles').click();
      await type(page, '02/04/27');
      await page.waitForTimeout(300);
      await page.keyboard.press('Enter');
      await expect
        .poll(() => typedLines(page))
        .toEqual(['2 |  |  | 30/06/2027', '1 |  |  | 02/04/2027']);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('"3*" vale na entrada, e o Enter e as setas escolhem pelo nome', async () => {
    const { page } = await openEntry([
      ['Cerveja Lata', LATA],
      ['Suco de Laranja', SUCO],
      ['Suco de Uva', 'UVA1'],
    ]);
    const search = async (text: string): Promise<void> => {
      await type(page, text);
      await page.keyboard.press('Enter');
      await page.getByText('Escolha o produto').waitFor();
    };
    try {
      await type(page, '12*');
      await page.waitForTimeout(300);
      await readBarcode(page, LATA);
      await expect.poll(() => typedLines(page)).toEqual(['12 |  | ']);
      await expect.poll(() => cursor(page)).toBe('leitor');
      await search('2*cerveja');
      await page.keyboard.press('Enter');
      await expect.poll(() => typedLines(page)).toEqual(['12 |  | ', '2 |  | ']);
      await search('suco');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect
        .poll(() => page.locator('.entry-lines strong').last().innerText())
        .toBe('Suco de Uva');
      await type(page, '0*');
      await page.waitForTimeout(300);
      await readBarcode(page, LATA);
      await missedCard(page).getByText('A quantidade antes do * vai de 1 a 999.').waitFor();
      await readBarcode(page, 'HTTPS://QR.EXEMPLO.COM.BR/A1B2');
      await missedCard(page).getByText('Era o QR Code da embalagem.').waitFor();
      expect(await typedLines(page)).toHaveLength(3);
      await openArea(page, 'Produtos');
      await page.getByRole('searchbox', { name: 'Buscar produto' }).waitFor();
      await readBarcode(page, 'HTTPS://QR.EXEMPLO.COM.BR/A1B2');
      await page.getByText('Era o QR Code da embalagem. Passe o código de barras.').waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  it('o custo do fardo digitado na lata pergunta antes de entrar', async () => {
    const { ctx, page } = await openEntry([['Cerveja Lata', LATA]]);
    ctx.database.current.prepare('UPDATE products SET price_cents = 550').run();
    try {
      await readBarcode(page, LATA);
      await page.getByLabel('Quantidade').fill('6');
      await page.getByLabel('Custo de cada').click();
      await type(page, '38,40');
      const warning = page.locator('.entry-lines').getByText('É o custo do fardo?');
      expect(await warning.isVisible()).toBe(false);
      await page.keyboard.press('Enter');
      await warning.waitFor();
      await saveEntry(page);
      const ask = page.getByRole('dialog', { name: 'O custo está certo?' });
      await ask.getByText('Cada unidade custa R$ 38,40').waitFor();
      await ask.getByRole('button', { name: 'Voltar' }).click();
      await expect.poll(() => cursor(page)).toBe('1 Custo de cada');
      expect(listEntries(ctx.database.current)).toEqual([]);
      await type(page, '5,60');
      await saveEntry(page);
      await ask.getByText('mais que o preço de venda').waitFor();
      await ask.getByRole('button', { name: 'Está certo' }).click();
      await page.getByText('Mercadoria no estoque.').waitFor();
      expect(listEntries(ctx.database.current)).toMatchObject([{ totalCostCents: 3360 }]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a entrada que só acertou o vendido sem estoque diz isso, e se desfaz', async () => {
    const { ctx, ids, page } = await openEntry([['Cerveja Lata', LATA]]);
    const [productId = 0] = ids;
    insertMovement(
      ctx.database.current,
      { productId, lotId: null, type: 'sale', qtyMilli: -2000, costCents: -600 },
      SYSTEM_ACTOR,
      ctx.clock.time.toISOString(),
    );
    const balance = (): number => productLedger(ctx.database.current, productId).totalQtyMilli;
    try {
      await readBarcode(page, LATA);
      await page.getByLabel('Quantidade').fill('6');
      await page.getByLabel('Custo de cada').fill('3,20');
      await saveEntry(page);
      await page.getByText('Mercadoria no estoque.').waitFor();
      await page.getByText('2 já tinham sido vendidas sem estoque').waitFor();
      expect(await page.getByText('já saiu do estoque').count()).toBe(0);
      expect(balance()).toBe(4000);
      await page.getByRole('button', { name: 'Desfazer entrada' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Desfazer entrada' }).click();
      await page.getByText('Entrada desfeita.').waitFor();
      expect(balance()).toBe(-2000);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('cadastro que mudou no meio, nome com muitos produtos e nota sem espaços', async () => {
    const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
    await addUser(ctx, 'Loja', 'admin', PIN);
    const caixa = product(ctx, 'Cerveja Caixa', 'CERVCX');
    const setPack = ctx.database.current.prepare(
      "UPDATE product_codes SET factor_milli = ? WHERE code = 'CERVCX'",
    );
    setPack.run(12_000);
    for (let i = 1; i <= 14; i += 1) {
      product(ctx, `Salgadinho ${String(i)}`, `SALG${String(i)}`);
    }
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const page = await edge.newPage({ width: 1024, height: 768 });
    try {
      await enterWithPin(page, address, 'Loja', PIN);
      await openArea(page, 'Entrada');
      const scan = page.getByPlaceholder('Passe o produto ou o fardo no leitor');
      const main = page.locator('main');

      // Mais de 10 com o nome: a tela diz; apagar o texto ou Esc fecha a escolha.
      await scan.fill('salgadinho');
      await scan.press('Enter');
      await page.getByText('10 de 14. Digite mais do nome para ver os outros.').waitFor();
      await scan.press('Escape');
      expect(await main.innerText()).not.toContain('Escolha o produto');

      await scan.fill('CERVCX');
      await scan.press('Enter');
      await page.getByLabel('Quantidade').fill('2');
      await page.getByLabel('Total').fill('60');
      await page.getByLabel('Fornecedor ou nota (opcional)').fill('NOTA'.repeat(50));
      setPack.run(6_000); // outra pessoa corrige o fardo no cadastro
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      await page.getByText('a embalagem agora tem 6 unidades, e não 12').waitFor();
      expect(await main.innerText()).toContain('Fardo com 6 · 12 unidades · 5,00 a unidade');
      expect(await cursor(page)).toBe('1 Quantidade');
      await page.getByRole('button', { name: 'Colocar no estoque' }).click();
      await page.getByText('Mercadoria no estoque.').waitFor();
      expect(productLedger(ctx.database.current, caixa).totalQtyMilli).toBe(12_000);

      // 200 letras sem espaço não alargam a tela, nem aqui nem na lista.
      const sideways =
        'document.documentElement.scrollWidth - document.documentElement.clientWidth';
      expect(await page.evaluate(sideways)).toBe(0);
      await page.goto(`${address}/entradas`);
      await page.getByText('NOTANOTA').waitFor();
      expect(await page.evaluate(sideways)).toBe(0);
      await page.goto(`${address}/produtos/${String(caixa)}`);
      await page.getByRole('heading', { name: 'Cerveja Caixa' }).waitFor();
      expect(await page.evaluate(sideways)).toBe(0);
    } finally {
      await page.close();
    }
  }, 120_000);
});
