// Caixa no Edge do Windows, com os tropeços do dia a dia: outro computador fechando ou
// vendendo no meio da contagem, resposta perdida, rede lenta, sair para atender, Enter em cada
// campo, passar da meia-noite.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { addCashMovement } from '../src/cash/movements.ts';
import {
  cashCurrent,
  closeCash,
  getCashReport,
  openCash,
  reopenCash,
  type CashReport,
} from '../src/cash/sessions.ts';
import { createProduct } from '../src/products/products.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, newTab, openArea, useEdge } from './helpers/edge.ts';
import { SAT_20H, twoDays } from './helpers/two-days.ts';

const PIN = '2580';
// O relógio do teste começa no domingo, 20/12/2026, às 18:00; a loja fecha à meia-noite.
const SUNDAY = 'domingo, 20/12';
const MONDAY = 'segunda, 21/12';

const edge = useEdge();

interface Store {
  ctx: AuthApp;
  address: string;
  page: Page;
}

function later(ctx: AuthApp, minutes: number): Date {
  ctx.clock.time = new Date(ctx.clock.time.getTime() + minutes * 60_000);
  return ctx.clock.time;
}

async function withStore(
  run: (store: Store) => Promise<void>,
  prepare?: (ctx: AuthApp) => void,
): Promise<void> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  prepare?.(ctx);
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage();
  try {
    await enterWithPin(page, address, 'Loja', PIN);
    await run({ ctx, address, page });
  } finally {
    await page.close();
  }
}

/** Abre o caixa com R$ 100,00, como se fosse em outro computador. */
function open(ctx: AuthApp, openingFloatCents = 10_000): CashReport {
  return openCash(ctx.database.current, { openingFloatCents }, SYSTEM_ACTOR, ctx.clock.time);
}

/** Fecha com as notas dadas (R$ 100, R$ 50…), deixando `left` na gaveta. */
function close(ctx: AuthApp, notes: Record<string, number>, left: number): CashReport {
  return closeCash(
    ctx.database.current,
    {
      count: { notes, coinsCents: 0 },
      leftInDrawerCents: left,
      checked: { pix: null, debit: null, credit: null },
      note: null,
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
}

let sales = 0;
let water = 0;
function sell(ctx: AuthApp, amountCents = 500): void {
  const db = ctx.database.current;
  if (sales === 0 || db.prepare('SELECT 1 FROM products WHERE id = ?').get(water) === undefined) {
    water = createProduct(
      db,
      {
        name: 'Água 500ml',
        categoryId: null,
        priceCents: 500,
        refCost: 0,
        minStockMilli: 0,
        tracksExpiry: false,
        expiryAlertDays: null,
        codes: [{ code: 'AGUA', factorMilli: 1000 }],
      },
      SYSTEM_ACTOR,
      ctx.clock.time,
    ).id;
  }
  sales += 1;
  const packs = amountCents / 500;
  finalizeSale(
    db,
    {
      clientId: `venda-caixa-${String(sales).padStart(4, '0')}`,
      lines: [{ productId: water, code: 'AGUA', packs, unitPriceCents: 500 }],
      payments: [{ method: 'cash', amountCents }],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
}

const status = (ctx: AuthApp, id: number) =>
  getCashReport(ctx.database.current, id, ctx.clock.time)?.session.status;
const note = (page: Page, reais: number) =>
  page.getByRole('textbox', { name: `Notas de R$ ${String(reais)}`, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
/** "Abrir o caixa com R$ 100,00": o botão diz o valor lido. */
const openButton = (page: Page) => page.getByRole('button', { name: /^Abrir o caixa com R\$/ });
/** O valor da linha "Devia ter na gaveta" do passo 2, sem o espaço que não quebra. */
const line = async (page: Page, label: string): Promise<string> =>
  (await page.locator('.kv', { hasText: label }).locator('strong').innerText()).replace(/\s/g, ' ');

async function count(page: Page, address: string, notes: Record<number, number>): Promise<void> {
  await page.goto(`${address}/caixa/fechar`);
  for (const [value, quantity] of Object.entries(notes)) {
    await note(page, Number(value)).fill(String(quantity));
  }
  await button(page, 'Conferir').click();
  await page.getByRole('heading', { name: '2. Confira' }).waitFor();
}

/** O pedido chega ao servidor, e a resposta se perde no caminho (só na 1ª vez). */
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

/** Voltar para a janela do sistema, depois de um tempo em outra. */
async function comeBack(page: Page): Promise<void> {
  await page.waitForTimeout(2100);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
}

describe('fechar o caixa com outro computador mexendo nele (Edge)', () => {
  it('a tela parada no caixa de domingo não fecha o de segunda', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const sunday = open(ctx).session.id;
      await count(page, address, { 100: 1 });
      await expect.poll(() => page.locator('.badge').first().innerText()).toBe('Certo');
      // No outro: fecha o domingo, com outras notas, e, passada a meia-noite, abre a segunda.
      close(ctx, { '5000': 2 }, 10_000);
      later(ctx, 6 * 60 + 10);
      const monday = open(ctx).session.id;
      await button(page, 'Fechar o caixa').click();
      await page.getByText('Este caixa já tinha sido fechado, em outra tela.').waitFor();
      expect(page.url()).toBe(`${address}/caixa/${String(sunday)}`);
      await page.getByRole('heading', { name: `Caixa de ${SUNDAY}` }).waitFor();
      expect(status(ctx, monday)).toBe('open');
    });
  });

  it('uma venda no meio muda a conta: avisa, mostra a de agora e só então fecha', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const id = open(ctx).session.id;
      await count(page, address, { 100: 1 });
      await expect.poll(() => page.locator('.badge').first().innerText()).toBe('Certo');
      sell(ctx);
      await button(page, 'Fechar o caixa').click();
      await page.getByText('O caixa mudou enquanto você conferia.').waitFor();
      expect(status(ctx, id)).toBe('open');
      await expect
        .poll(async () => (await page.locator('.badge').first().innerText()).replace(/\s/g, ' '))
        .toBe('Faltou R$ 5,00');
      expect(await line(page, 'Devia ter na gaveta')).toBe('R$ 105,00');
      await button(page, 'Fechar o caixa').click();
      await page.getByRole('heading', { name: `Caixa de ${SUNDAY}` }).waitFor();
      expect(status(ctx, id)).toBe('closed');
    });
  });

  it('a resposta do fechamento se perde: tentar de novo leva ao fechamento', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const id = open(ctx).session.id;
      await count(page, address, { 100: 1 });
      await loseFirstReply(page, '**/api/cash/close');
      await button(page, 'Fechar o caixa').click();
      await page.getByText('Sem conexão com o servidor. Tente de novo.').waitFor();
      await button(page, 'Fechar o caixa').click();
      await page.getByRole('heading', { name: `Caixa de ${SUNDAY}` }).waitFor();
      // É o fechamento desta contagem, e não de outra pessoa.
      expect(await page.getByText('Este caixa já tinha sido fechado').count()).toBe(0);
      expect(status(ctx, id)).toBe('closed');
    });
  });
});

describe('troco inicial digitado errado (Edge)', () => {
  it('o botão diz o valor lido, e o erro se corrige com o caixa aberto', async () => {
    await withStore(async ({ ctx, address, page }) => {
      await openArea(page, 'Caixa');
      const float = page.getByLabel('Dinheiro na gaveta para o troco');
      await float.fill('12000');
      await button(page, 'Abrir o caixa com R$ 12.000,00').click();
      await page.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();

      // No fechamento, a tela diz que o troco inicial pode ser o erro.
      await page.goto(`${address}/caixa/fechar`);
      await page.getByRole('cell', { name: 'Moedas total em R$' }).waitFor();
      await count(page, address, { 100: 1, 20: 1 });
      await page.getByText(/O caixa abriu com R\$\s12\.000,00\. Se o troco inicial/).waitFor();
      await page.locator('.field-warning').getByRole('link', { name: 'Caixa' }).click();

      await button(page, 'Corrigir o troco inicial').click();
      const dialog = page.getByRole('dialog', { name: 'Corrigir o troco inicial' });
      await dialog.getByRole('button', { name: 'Corrigir', exact: true }).click();
      await dialog.getByText('Digite o dinheiro que havia na gaveta ao abrir.').waitFor();
      await loseFirstReply(page, '**/api/cash/sessions/*/opening');
      await page.keyboard.type('120', { delay: 70 });
      await dialog.getByText(/R\$\s120,00/).waitFor();
      await page.keyboard.press('Enter');
      await dialog.getByText('Sem conexão com o servidor. Tente de novo.').waitFor();
      await page.keyboard.press('Enter');
      await page.getByText(/Troco inicial corrigido para R\$\s120,00\./).waitFor();
      expect(await line(page, 'Troco inicial')).toBe('120,00');
      const db = ctx.database.current;
      expect(cashCurrent(db, ctx.clock.time).open?.session.openingFloatCents).toBe(12_000);
      const corrected = db
        .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'cash_opening_corrected'")
        .get();
      expect(corrected).toEqual({ n: 1 });

      // A contagem que estava pela metade continua, e agora confere.
      await page.goto(`${address}/caixa/fechar`);
      await button(page, 'Conferir').click();
      await page.locator('.badge', { hasText: 'Certo' }).first().waitFor();
    });
  });
});

describe('resposta perdida e rede lenta (Edge)', () => {
  it('abrir, desfazer e reabrir de novo depois da resposta perdida', async () => {
    await withStore(async ({ ctx, page }) => {
      await openArea(page, 'Caixa');
      await loseFirstReply(page, '**/api/cash/open');
      await page.getByLabel('Dinheiro na gaveta para o troco').fill('100');
      await openButton(page).click();
      await page.getByText('Sem conexão com o servidor. Tente de novo.').waitFor();
      await openButton(page).click();
      await page.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();

      addCashMovement(
        ctx.database.current,
        { type: 'withdrawal', amountCents: 3000, reason: 'Gelo' },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
      await comeBack(page);
      await button(page, 'Desfazer').click();
      const dialog = page.getByRole('dialog', { name: 'Desfazer?' });
      await loseFirstReply(page, '**/api/cash/movements/*/undo');
      await dialog.getByRole('button', { name: 'Desfazer', exact: true }).click();
      await dialog.getByText('Sem conexão com o servidor. Tente de novo.').waitFor();
      await dialog.getByRole('button', { name: 'Desfazer', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
      await page.getByText('Desfeito às').waitFor();

      const id = close(ctx, { '10000': 1 }, 10_000).session.id;
      await comeBack(page);
      await button(page, 'Reabrir o caixa').click();
      const reopen = page.getByRole('dialog', { name: 'Reabrir o caixa?' });
      await loseFirstReply(page, '**/api/cash/sessions/*/reopen');
      await reopen.getByRole('button', { name: 'Reabrir o caixa', exact: true }).click();
      await reopen.getByText('Sem conexão com o servidor. Tente de novo.').waitFor();
      await reopen.getByRole('button', { name: 'Reabrir o caixa', exact: true }).click();
      await page.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();
      expect(getCashReport(ctx.database.current, id, ctx.clock.time)?.session.reopenCount).toBe(1);
    });
  });

  it('retirada sem resposta: a tela diz se ela entrou, e não lança duas vezes', async () => {
    await withStore(async ({ ctx, page }) => {
      const id = open(ctx).session.id;
      await openArea(page, 'Caixa');
      // A tela termina de abrir antes de a rede cair.
      await button(page, 'Retirar dinheiro').waitFor();
      const withdraw = async (): Promise<void> => {
        await button(page, 'Retirar dinheiro').click();
        const dialog = page.getByRole('dialog', { name: 'Retirar dinheiro' });
        await dialog.getByLabel('Valor').fill('30');
        await dialog.getByLabel('Motivo').fill('Gelo ');
        await dialog.getByRole('button', { name: 'Retirar dinheiro' }).click();
        await dialog.getByText('Sem conexão com o servidor. Tente de novo.').waitFor();
        await dialog.getByRole('button', { name: 'Voltar' }).click();
        await dialog.waitFor({ state: 'detached' });
      };
      const movements = () =>
        getCashReport(ctx.database.current, id, ctx.clock.time)?.movements.length;
      // Entrou, e só a resposta se perdeu. A rede fica fora mais um pouco: não dá para refazer.
      await loseFirstReply(page, '**/api/cash/movements');
      await page.route('**/api/cash/current', (route) => route.abort('connectionrefused'));
      await withdraw();
      await page.getByText('Esperando o servidor dizer se ele entrou').waitFor();
      expect(await button(page, 'Retirar dinheiro').isDisabled()).toBe(true);
      await page.unroute('**/api/cash/current');
      await page.getByText('O lançamento entrou: R$ 30,00 retirados da gaveta.').waitFor();
      await page.getByText('Gelo').waitFor();
      expect(movements()).toBe(1);

      // O pedido nem chegou: refazer é o certo, e é um só.
      await page.unroute('**/api/cash/movements');
      await page.route('**/api/cash/movements', (route) => route.abort('connectionrefused'));
      await withdraw();
      await page.getByText('O lançamento não entrou. Faça de novo.').waitFor();
      expect(await button(page, 'Retirar dinheiro').isDisabled()).toBe(false);
      expect(movements()).toBe(1);
    });
  });

  it('retirada só com o teclado: valor, Enter, motivo, Enter', async () => {
    await withStore(async ({ ctx, page }) => {
      const id = open(ctx).session.id;
      await openArea(page, 'Caixa');
      await button(page, 'Retirar dinheiro').click();
      for (const text of ['36', 'gelo']) {
        await page.keyboard.type(text, { delay: 70 });
        await page.keyboard.press('Enter');
      }
      await page.getByText('R$ 36,00 retirados da gaveta.').waitFor();
      expect(getCashReport(ctx.database.current, id, ctx.clock.time)?.movements).toMatchObject([
        { amountCents: 3600, reason: 'gelo' },
      ]);
    });
  });

  it('com o pedido indo, a janela não fecha nem deixa recontar', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const id = open(ctx).session.id;
      const slow = async (pattern: string): Promise<void> => {
        await page.route(pattern, async (route) => {
          await page.waitForTimeout(1200);
          await route.fallback();
        });
      };
      await slow('**/api/cash/movements');
      await slow('**/api/cash/close');
      await page.goto(`${address}/caixa`);
      await button(page, 'Retirar dinheiro').click();
      const dialog = page.getByRole('dialog', { name: 'Retirar dinheiro' });
      await dialog.getByLabel('Valor').fill('3');
      await dialog.getByLabel('Motivo').fill('Gelo');
      await page.keyboard.press('Enter');
      await dialog.getByText('Registrando…').waitFor();
      expect(await dialog.getByRole('button', { name: 'Voltar' }).isDisabled()).toBe(true);
      await page.keyboard.press('Escape');
      expect(await dialog.isVisible()).toBe(true);
      await page.getByText('retirados da gaveta.').waitFor();

      await count(page, address, { 50: 1 });
      await button(page, 'Fechar o caixa').click();
      await button(page, 'Fechando…').waitFor();
      expect(await button(page, 'Contar de novo').isDisabled()).toBe(true);
      await page.getByRole('heading', { name: `Caixa de ${SUNDAY}` }).waitFor();
      expect(status(ctx, id)).toBe('closed');
    });
  });
});

describe('a aba Hoje em dia (Edge)', () => {
  it('a venda de outro computador aparece, no total e na lista', async () => {
    await withStore(async ({ ctx, page }) => {
      open(ctx);
      await openArea(page, 'Caixa');
      await page.getByText('Nenhuma venda ainda.').waitFor();
      sell(ctx, 1500);
      await comeBack(page);
      await page.getByText('1 venda', { exact: true }).waitFor();
      const list = page.getByRole('region', { name: 'Vendas', exact: true });
      await expect.poll(() => list.getByRole('row').count(), { timeout: 5000 }).toBe(2);
      // E o que ela mesma lança também traz as vendas novas.
      sell(ctx);
      await button(page, 'Colocar dinheiro').click();
      await page.getByLabel('Valor').fill('5');
      await page.getByLabel('Motivo').fill('Troco');
      await page.keyboard.press('Enter');
      await page.getByText('2 vendas', { exact: true }).waitFor();
      await expect.poll(() => list.getByRole('row').count(), { timeout: 5000 }).toBe(3);
    });
  });

  it('aberto mais de uma noite: o dia aparece ao lado da hora', async () => {
    await withStore(
      async ({ page }) => {
        await openArea(page, 'Caixa');
        const list = page.getByRole('region', { name: 'Vendas', exact: true });
        await list.getByRole('columnheader', { name: 'Quando' }).waitFor();
        const times = list.getByRole('link');
        expect(await times.allInnerTexts()).toEqual(['21/12, 18:01', '20/12, 18:07']);
        await page.getByText('Retirado em 21/12, 18:01').waitFor();
      },
      (ctx) => {
        open(ctx);
        later(ctx, 7);
        sell(ctx);
        later(ctx, 24 * 60 - 6);
        sell(ctx);
        addCashMovement(
          ctx.database.current,
          { type: 'withdrawal', amountCents: 3000, reason: 'Gelo' },
          SYSTEM_ACTOR,
          ctx.clock.time,
        );
      },
    );
  });
});

describe('a contagem da gaveta (Edge)', () => {
  it('sair para atender, F5 e a sessão que cai não apagam a contagem', async () => {
    await withStore(async ({ ctx, address, page }) => {
      open(ctx);
      await page.goto(`${address}/caixa/fechar`);
      await note(page, 50).fill('3');
      await page.getByLabel('Total das moedas').fill('4,50');
      await page.getByLabel('Pix').fill('120');
      await openArea(page, 'Vender');
      await openArea(page, 'Caixa');
      await page.getByRole('link', { name: 'Fechar o caixa' }).click();
      await page.getByText('Continuando a contagem de').waitFor();
      expect(await note(page, 50).inputValue()).toBe('3');
      expect(await page.getByLabel('Total das moedas').inputValue()).toBe('4,50');
      expect(await page.getByLabel('Pix').inputValue()).toBe('120');

      // Entrou dinheiro depois: avisa que a contagem ficou velha.
      sell(ctx);
      await page.reload();
      await page.getByText('Depois dela entrou ou saiu dinheiro').waitFor();
      expect(await note(page, 50).inputValue()).toBe('3');

      // A sessão termina na hora de conferir: depois do PIN, a contagem continua lá.
      await page.context().clearCookies();
      await button(page, 'Conferir').click();
      await page.getByLabel('PIN de Loja', { exact: true }).waitFor();
      await page.keyboard.type(PIN);
      await expect.poll(() => note(page, 50).inputValue(), { timeout: 5000 }).toBe('3');

      await button(page, 'Começar do zero').click();
      expect(await note(page, 50).inputValue()).toBe('');
      await page.reload();
      await note(page, 50).waitFor();
      expect(await page.getByText('Continuando a contagem').count()).toBe(0);
    });
  });

  it('o Enter leva de campo em campo, e em branco não confere', async () => {
    await withStore(async ({ ctx, address, page }) => {
      open(ctx);
      await page.goto(`${address}/caixa/fechar`);
      await note(page, 200).waitFor();
      // Nada digitado: não mostra quanto devia ter.
      await button(page, 'Conferir').click();
      await page.getByText('Gaveta vazia? Digite 0 nas moedas.').waitFor();
      expect(await page.getByText('Devia ter na gaveta').count()).toBe(0);

      await note(page, 200).focus();
      for (const quantity of ['0', '1', '0', '0', '0', '0', '0']) {
        await page.keyboard.press(`Digit${quantity}`);
        await page.keyboard.press('Enter');
      }
      expect(await note(page, 100).inputValue()).toBe('1');
      expect(await page.evaluate("document.activeElement.getAttribute('aria-label')")).toBe(
        'Total das moedas',
      );
      expect(await page.getByText('Devia ter na gaveta').count()).toBe(0);
      // Moedas, Pix, débito e crédito; o último confere.
      for (let field = 0; field < 4; field += 1) await page.keyboard.press('Enter');
      await page.getByRole('heading', { name: '2. Confira' }).waitFor();
      expect(await page.locator('.badge').first().innerText()).toBe('Certo');
    });
  });

  it('a venda que entra no meio da contagem explica a diferença', async () => {
    await withStore(async ({ ctx, address, page }) => {
      open(ctx);
      // Vendido com a tela aberta, antes de contar: não é "no meio da contagem".
      await page.goto(`${address}/caixa/fechar`);
      await note(page, 100).waitFor();
      sell(ctx, 1000);
      const started = page.waitForResponse('**/api/cash/current');
      await note(page, 100).fill('1');
      await started;
      await note(page, 10).fill('1');
      sell(ctx, 500);
      await button(page, 'Conferir').click();
      await expect
        .poll(async () => (await page.locator('.badge').first().innerText()).replace(/\s/g, ' '))
        .toBe('Faltou R$ 5,00');
      await page
        .getByText('Depois que você começou a contar, entraram R$ 5,00 no caixa.')
        .waitFor();

      await button(page, 'Contar de novo').click();
      await note(page, 5).fill('1');
      await button(page, 'Conferir').click();
      await expect.poll(() => page.locator('.badge').first().innerText()).toBe('Certo');
      expect(await page.getByText('Depois que você começou a contar').count()).toBe(0);
    });
  });

  it('mexer num campo não faz a contagem velha passar por nova', async () => {
    await withStore(async ({ ctx, address, page }) => {
      open(ctx);
      await page.goto(`${address}/caixa/fechar`);
      await note(page, 50).fill('1');
      // Saiu para atender: a venda torna a contagem velha.
      await openArea(page, 'Vender');
      sell(ctx, 1000);
      for (const quantity of ['1', '2']) {
        await page.goto(`${address}/caixa/fechar`);
        await page.getByText('Depois dela entrou ou saiu dinheiro').waitFor();
        await note(page, 10).fill(quantity);
      }
    });
  });

  it('corrigir durante o "Conferindo…" vale', async () => {
    await withStore(async ({ ctx, address, page }) => {
      open(ctx);
      await page.goto(`${address}/caixa/fechar`);
      await note(page, 100).fill('2');
      let answer = (): void => undefined;
      const slow = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await page.route('**/api/cash/current', async (route) => {
        await slow;
        await route.continue();
      });
      await button(page, 'Conferir').click();
      await button(page, 'Conferindo…').waitFor();
      await note(page, 100).fill('1');
      await button(page, 'Conferir').waitFor();
      answer();
      await page.waitForTimeout(300);
      expect(await page.getByText('Você contou').count()).toBe(0);
      await button(page, 'Conferir').click();
      await page.getByRole('heading', { name: '2. Confira' }).waitFor();
      expect(await line(page, 'Você contou')).toBe('R$ 100,00');
      expect(await page.locator('.badge').first().innerText()).toBe('Certo');
    });
  });

  it('clicar no campo que já está com o cursor não mistura os valores', async () => {
    await withStore(
      async ({ ctx, address, page }) => {
        // O troco vem escrito, e o cursor já está nele.
        await page.goto(`${address}/caixa`);
        const float = page.getByLabel('Dinheiro na gaveta para o troco');
        await expect.poll(() => float.inputValue()).toBe('100,00');
        await float.click({ position: { x: 14, y: 20 } });
        await page.waitForTimeout(500);
        await float.click({ position: { x: 14, y: 20 } });
        await page.keyboard.type('80', { delay: 70 });
        expect(await float.inputValue()).toBe('80');
        await openButton(page).click();
        await page.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();
        const opened = cashCurrent(ctx.database.current, ctx.clock.time).open;
        expect(opened?.session.openingFloatCents).toBe(8000);

        await count(page, address, { 200: 3 });
        await button(page, 'Contar de novo').click();
        await note(page, 200).click();
        await page.keyboard.type('4', { delay: 70 });
        expect(await note(page, 200).inputValue()).toBe('4');
        // Para emendar o valor, o clique seguinte põe o cursor no lugar.
        await note(page, 200).fill('45');
        await note(page, 100).click();
        await note(page, 200).click({ position: { x: 4, y: 10 } });
        await page.waitForTimeout(1100);
        await note(page, 200).click({ position: { x: 4, y: 10 } });
        await page.keyboard.press('Delete');
        expect(await note(page, 200).inputValue()).not.toBe('');
      },
      (ctx) => {
        open(ctx);
        close(ctx, { '10000': 1 }, 10_000);
        later(ctx, 24 * 60);
      },
    );
  });

  it('contar de novo mantém o que fica na gaveta e a observação', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const id = open(ctx).session.id;
      await count(page, address, { 50: 2 });
      expect(await page.getByLabel('Fica na gaveta').inputValue()).toBe('100,00');
      await page.getByLabel('Fica na gaveta').fill('80');
      await page.getByLabel('Observação').fill('Faltou troco');
      await button(page, 'Contar de novo').click();
      await page.getByLabel('Total das moedas').fill('1,00');
      await button(page, 'Conferir').click();
      await page.getByRole('heading', { name: '2. Confira' }).waitFor();
      expect(await page.getByLabel('Fica na gaveta').inputValue()).toBe('80');
      expect(await page.getByLabel('Observação').inputValue()).toBe('Faltou troco');
      await button(page, 'Fechar o caixa').click();
      await page.getByRole('heading', { name: `Caixa de ${SUNDAY}` }).waitFor();
      expect(getCashReport(ctx.database.current, id, ctx.clock.time)?.session.closing).toEqual(
        expect.objectContaining({ leftInDrawerCents: 8000, note: 'Faltou troco' }),
      );
    });
  });

  it('valor impossível no Pix: diz o campo antes de conferir', async () => {
    await withStore(async ({ ctx, address, page }) => {
      open(ctx);
      await page.goto(`${address}/caixa/fechar`);
      await note(page, 100).fill('1');
      await page.getByLabel('Pix').fill('7890199001074');
      await button(page, 'Conferir').click();
      await page.getByText('Confira o valor de Pix.').waitFor();
      expect(await page.getByLabel('Pix').getAttribute('aria-invalid')).toBe('true');
      expect(await page.getByRole('heading', { name: '2. Confira' }).count()).toBe(0);
    });
  });
});

describe('conferir o Pix num dia de devolução (Edge)', () => {
  it('devolveu mais do que vendeu: o valor com sinal de menos confere', async () => {
    await withStore(
      async ({ ctx, address, page }) => {
        await page.goto(`${address}/caixa/fechar`);
        await page.getByText('Foi devolvido mais do que vendido').first().waitFor();
        await note(page, 50).fill('1');
        await page.getByLabel('Pix').fill('-5,00');
        await page.getByLabel('Débito').fill('−7,71');
        await button(page, 'Conferir').click();
        const row = page.getByRole('row', { name: /^Pix/ });
        await row.getByText('Certo').waitFor();
        await button(page, 'Fechar o caixa').click();
        await page.getByRole('heading', { name: 'Caixa de sábado, 19/12' }).waitFor();
        const closed = cashCurrent(ctx.database.current, ctx.clock.time);
        expect(closed.open).toBeNull();
        expect(closed.reopenable?.closing?.checked).toEqual({
          pix: -500,
          debit: -771,
          credit: null,
        });
      },
      (ctx) => {
        twoDays(ctx.database.current);
        ctx.clock.time = SAT_20H;
      },
    );
  });
});

describe('reabrir (Edge)', () => {
  it('passada a meia-noite, reabrir a noite vem antes de abrir o dia seguinte', async () => {
    await withStore(
      async ({ ctx, page }) => {
        await openArea(page, 'Caixa');
        await page.getByRole('heading', { name: `O caixa de ${SUNDAY} já foi fechado` }).waitFor();
        await page.getByText('Reabra-o até 21/12, 01:00').waitFor();
        expect(await page.getByLabel('Dinheiro na gaveta para o troco').count()).toBe(0);
        await button(page, `Abrir o caixa de ${MONDAY}`).click();
        await page.getByLabel('Dinheiro na gaveta para o troco').waitFor();
        // Passado o prazo, a tela já aberta oferece só o dia novo.
        later(ctx, 60);
        await comeBack(page);
        await button(page, 'Reabrir o caixa').waitFor({ state: 'detached' });
        await page.getByRole('heading', { name: `Abrir o caixa de ${MONDAY}` }).waitFor();
      },
      (ctx) => {
        open(ctx);
        later(ctx, 5 * 60 + 50);
        close(ctx, { '10000': 1 }, 10_000);
        later(ctx, 20);
      },
    );
  });

  it('contagem errada: ao reabrir, a tela pergunta onde está o dinheiro', async () => {
    await withStore(
      async ({ ctx, address, page }) => {
        const reopen = async (where: string): Promise<void> => {
          await page.goto(`${address}/caixa`);
          await button(page, 'Reabrir o caixa').click();
          const dialog = page.getByRole('dialog', { name: 'Reabrir o caixa?' });
          await dialog.getByRole('button', { name: 'Reabrir o caixa', exact: true }).click();
          await dialog.getByText('Diga onde está o dinheiro.').waitFor();
          await dialog.getByRole('radio', { name: where }).click();
          await dialog.getByRole('button', { name: 'Reabrir o caixa', exact: true }).click();
          await page.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();
        };
        // Dez notas de R$ 100 em vez de uma: R$ 900,00 que nunca existiram.
        await reopen('Na gaveta');
        await count(page, address, { 100: 1 });
        expect(await line(page, 'Devia ter na gaveta')).toBe('R$ 100,00');
        expect(await page.locator('.badge').first().innerText()).toBe('Certo');

        // Respondeu errado: o passo 2 diz por que a conta não bate.
        close(ctx, { '10000': 10 }, 10_000);
        await reopen('Fora da gaveta');
        await count(page, address, { 100: 1 });
        expect(await line(page, 'Devia ter na gaveta')).toBe('−R$ 800,00');
        await page.getByText('contaram como tirados da gaveta').waitFor();
      },
      (ctx) => {
        open(ctx);
        close(ctx, { '10000': 10 }, 10_000);
      },
    );
  });

  it('contagem errada com o dinheiro já fora: a tela pergunta quanto saiu', async () => {
    await withStore(
      async ({ page, address }) => {
        await openArea(page, 'Caixa');
        await button(page, 'Reabrir o caixa').click();
        const dialog = page.getByRole('dialog', { name: 'Reabrir o caixa?' });
        await dialog.getByRole('radio', { name: 'Fora da gaveta' }).click();
        await dialog.getByText('Esse fechamento deu “Sobrou R$ 50,00”.').waitFor();
        expect(await dialog.getByLabel('Quanto saiu da gaveta').inputValue()).toBe('150,00');
        await page.keyboard.type('100', { delay: 70 });
        await page.keyboard.press('Enter');
        await page.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();
        await count(page, address, { 50: 1 });
        expect(await page.locator('.badge').first().innerText()).toBe('Certo');
      },
      (ctx) => {
        // Havia 1×100 e 1×50; contou 1×100 e 2×50, tirou a nota de 100 e deixou a de 50.
        open(ctx, 15_000);
        close(ctx, { '10000': 1, '5000': 2 }, 5000);
      },
    );
  });

  it('reabrir com outra resposta depois de já reaberto: a tela diz o que valeu', async () => {
    await withStore(
      async ({ page, address }) => {
        await page.goto(`${address}/caixa/1`);
        const other = await newTab(page, `${address}/caixa`);
        const answer = async (tab: Page, where: string): Promise<void> => {
          await button(tab, 'Reabrir o caixa').click();
          const dialog = tab.getByRole('dialog', { name: 'Reabrir o caixa?' });
          await dialog.getByRole('radio', { name: where }).waitFor();
        };
        await answer(page, 'Fora da gaveta');
        await answer(other, 'Na gaveta');
        for (const [tab, where] of [
          [other, 'Na gaveta'],
          [page, 'Fora da gaveta'],
        ] as const) {
          const dialog = tab.getByRole('dialog', { name: 'Reabrir o caixa?' });
          await dialog.getByRole('radio', { name: where }).click();
          await dialog.getByRole('button', { name: 'Reabrir o caixa', exact: true }).click();
          await tab.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();
        }
        await page.getByText('O caixa já foi reaberto, sem contar R$ 50,00 como tirados').waitFor();
      },
      (ctx) => {
        open(ctx);
        close(ctx, { '10000': 1 }, 5000);
      },
    );
  });

  it('relógio adiantado uma vez: a tela oferece o caixa de hoje', async () => {
    await withStore(
      async ({ page }) => {
        await openArea(page, 'Caixa');
        await page.getByRole('heading', { name: `O caixa de ${SUNDAY} já foi fechado` }).waitFor();
        await button(page, 'Reabrir o caixa').waitFor();
      },
      (ctx) => {
        open(ctx);
        close(ctx, { '10000': 1 }, 10_000);
        // O relógio pula um dia, alguém abre e fecha, e ele é acertado.
        later(ctx, 24 * 60);
        open(ctx);
        close(ctx, { '10000': 1 }, 10_000);
        later(ctx, -24 * 60 + 60);
      },
    );
  });

  it('relógio já esteve adiantado: o caixa de hoje se reabre', async () => {
    await withStore(
      async ({ ctx, page }) => {
        await openArea(page, 'Caixa');
        await page.getByRole('heading', { name: `O caixa de ${MONDAY} já foi fechado` }).waitFor();
        await button(page, 'Reabrir o caixa').click();
        const dialog = page.getByRole('dialog', { name: 'Reabrir o caixa?' });
        await dialog.getByRole('button', { name: 'Reabrir o caixa', exact: true }).click();
        await page.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();
        expect(cashCurrent(ctx.database.current, ctx.clock.time).open?.session.businessDate).toBe(
          '2026-12-21',
        );
      },
      (ctx) => {
        // O relógio marca segunda, e ainda é domingo.
        later(ctx, 24 * 60);
        open(ctx);
        close(ctx, { '10000': 1 }, 10_000);
        later(ctx, -24 * 60);
        open(ctx);
        close(ctx, { '10000': 1 }, 10_000);
        later(ctx, 24 * 60);
      },
    );
  });
});

describe('dias anteriores (Edge)', () => {
  it('voltar do detalhe de um dia deixa a lista onde estava', async () => {
    await withStore(
      async ({ page, address }) => {
        await page.setViewportSize({ width: 1024, height: 500 });
        await page.goto(`${address}/caixa/anteriores?de=2026-11-01&ate=2026-12-31`);
        const day = page.getByRole('link', { name: 'Terça, 01/12' });
        await day.scrollIntoViewIfNeeded();
        const before = Number(await page.evaluate('window.scrollY'));
        expect(before).toBeGreaterThan(200);
        await day.click();
        await page.getByRole('heading', { name: 'Caixa de terça, 01/12' }).waitFor();
        await button(page, 'Voltar').click();
        await day.waitFor();
        await expect
          .poll(async () => Math.abs(Number(await page.evaluate('window.scrollY')) - before))
          .toBeLessThan(5);
      },
      (ctx) => {
        const end = ctx.clock.time;
        later(ctx, -30 * 24 * 60);
        for (let day = 0; day < 25; day += 1) {
          open(ctx);
          close(ctx, { '10000': 1 }, 10_000);
          later(ctx, 24 * 60);
        }
        ctx.clock.time = end;
      },
    );
  });

  it('o fechamento aberto na tela acompanha o que outro computador fez', async () => {
    await withStore(
      async ({ ctx, page, address }) => {
        const reopen = (): void => {
          reopenCash(ctx.database.current, 1, SYSTEM_ACTOR, ctx.clock.time);
        };
        await page.goto(`${address}/caixa/1`);
        await page.getByRole('heading', { name: `Caixa de ${SUNDAY}` }).waitFor();
        await expect.poll(() => page.locator('.badge').first().innerText()).toBe('Certo');
        reopen();
        sell(ctx, 1000);
        close(ctx, { '10000': 1 }, 10_000);
        await comeBack(page);
        await expect
          .poll(async () => (await page.locator('.badge').first().innerText()).replace(/\s/g, ' '))
          .toBe('Faltou R$ 10,00');
        reopen();
        await comeBack(page);
        await page.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();
      },
      (ctx) => {
        open(ctx);
        close(ctx, { '10000': 1 }, 10_000);
      },
    );
  });

  it('duas abas: a que ficou no fechamento reabre o que já foi reaberto', async () => {
    await withStore(
      async ({ page, address }) => {
        await page.goto(`${address}/caixa/1`);
        const other = await newTab(page, `${address}/caixa/1`);
        for (const tab of [page, other]) {
          await button(tab, 'Reabrir o caixa').click();
          const dialog = tab.getByRole('dialog', { name: 'Reabrir o caixa?' });
          await dialog.getByRole('button', { name: 'Reabrir o caixa', exact: true }).click();
          await tab.getByRole('heading', { name: 'Caixa aberto', exact: true }).waitFor();
        }
      },
      (ctx) => {
        open(ctx);
        close(ctx, { '10000': 1 }, 10_000);
      },
    );
  });
});
