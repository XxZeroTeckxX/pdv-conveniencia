// A tela de entrada e a sessão no Edge do Windows: primeiro acesso em duas janelas, PIN
// errado e Enter, o segundo usuário criado em outro computador, a rede caindo na hora de abrir,
// trocar de usuário com algo por salvar e sair.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { openCash } from '../src/cash/sessions.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { updateUser } from '../src/users/users.ts';
import { addUser, startAuthApp, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, openArea, useEdge } from './helpers/edge.ts';
import { product, stockIn } from './helpers/two-days.ts';

const PIN = '2580';
/** Para o que chega sozinho: o `expect.poll` desiste em 1 s. */
const SOON = { timeout: 8000 };

const edge = useEdge();

interface Store {
  ctx: AuthApp;
  address: string;
  page: Page;
}

async function withStore(
  users: readonly [name: string, role: 'admin' | 'owner', pin: string][],
  run: (store: Store) => Promise<void>,
): Promise<void> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  for (const [name, role, pin] of users) await addUser(ctx, name, role, pin);
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage({ width: 1024, height: 768 });
  try {
    await run({ ctx, address, page });
  } finally {
    await page.close();
  }
}

/** A pessoa volta para a janela, passados os 2 s em que trocar de janela não busca de novo. */
async function comeBack(page: Page): Promise<void> {
  await page.waitForTimeout(2100);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
}

const pinPad = (page: Page) => page.locator('.pinpad');
const menu = (page: Page) => page.getByRole('navigation', { name: 'Menu' });

describe('primeiro acesso', () => {
  it('já feito em outra janela: esta vai para o PIN e diz por quê', async () => {
    await withStore([], async ({ ctx, address, page }) => {
      await page.goto(address);
      const pins = page.locator('input.pin');
      await page.getByLabel('Nome').fill('Loja');
      await pins.nth(0).fill(PIN);
      await pins.nth(1).fill(PIN);
      await addUser(ctx, 'Lia', 'admin', '1234');
      // (A tela também percebe sozinha, ao voltar para ela.)
      const start = page.getByRole('button', { name: 'Começar a usar' });
      await start.click({ timeout: 2000 }).catch(() => undefined);
      await page.getByText('O primeiro acesso já foi feito').waitFor();
      await pinPad(page).waitFor();
      await page.keyboard.type('1234');
      await menu(page).waitFor();
    });
  });

  it('só com o teclado: o Enter vai de campo em campo, e o PIN não vira nome', async () => {
    await withStore([], async ({ address, page }) => {
      await page.goto(address);
      await page.getByLabel('Nome').waitFor();
      for (const text of ['Dona Bia', '1234', '12']) {
        await page.keyboard.type(text, { delay: 70 });
        await page.keyboard.press('Enter');
      }
      await page.getByText('Os dois PINs estão diferentes.').waitFor();
      expect(await page.getByLabel('Nome').inputValue()).toBe('Dona Bia');
      for (const text of ['4321', '4321']) {
        await page.keyboard.type(text, { delay: 70 });
        await page.keyboard.press('Tab');
      }
      await page.getByRole('button', { name: 'Começar a usar' }).click();
      await menu(page).waitFor();
    });
  });

  it('no caixa, "Falta o primeiro acesso" sai sozinha quando ele é feito no servidor', async () => {
    await withStore([], async ({ ctx, address, page }) => {
      // O servidor de teste atende só neste PC; para o caixa, `allowedHere` vem falso.
      await page.route('**/api/session', async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { setup: { allowedHere: boolean } };
        body.setup.allowedHere = false;
        await route.fulfill({ response, json: body });
      });
      await page.goto(address);
      await page.getByRole('heading', { name: 'Falta o primeiro acesso' }).waitFor();
      await addUser(ctx, 'Loja', 'admin', PIN);
      await pinPad(page).waitFor(SOON);
    });
  });
});

describe('digitar o PIN', () => {
  it('Enter depois do PIN errado não apaga a mensagem', async () => {
    const users = [
      ['Loja', 'admin', PIN],
      ['Maria', 'owner', '1234'],
    ] as const;
    await withStore(
      users.map((user) => [...user]),
      async ({ address, page }) => {
        await page.goto(address);
        await page.getByText('Maria', { exact: true }).click();
        await page.keyboard.type('0000');
        const wrong = page.getByText('PIN errado. Restam 4 tentativas.');
        await wrong.waitFor();
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
        expect(await wrong.isVisible()).toBe(true);
        // Escolher outra pessoa, sim, começa de novo.
        await page.getByText('Loja', { exact: true }).click();
        expect(await wrong.isVisible()).toBe(false);
      },
    );
  });

  it('um número a mais não estraga o PIN certo seguinte', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ address, page }) => {
      await page.goto(address);
      await pinPad(page).waitFor();
      await page.keyboard.type('22580', { delay: 200 });
      await page.getByText('PIN errado. Restam 4 tentativas.').waitFor();
      await page.waitForTimeout(1000);
      // O Esc limpa o que ficou pela metade.
      await page.keyboard.type('12', { delay: 100 });
      await page.keyboard.press('Escape');
      await page.keyboard.type(PIN, { delay: 200 });
      await menu(page).waitFor(SOON);
    });
  });

  it('o teclado numérico vale com o NumLock desligado', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ address, page }) => {
      await page.goto(address);
      await pinPad(page).waitFor();
      const session = await page.context().newCDPSession(page);
      const keys = { 2: 'ArrowDown', 5: 'Clear', 8: 'ArrowUp', 0: 'Insert' } as const;
      for (const digit of [2, 5, 8, 0] as const) {
        const event = { key: keys[digit], code: `Numpad${String(digit)}`, location: 3 };
        await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event });
        await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
        await page.waitForTimeout(80);
      }
      await menu(page).waitFor(SOON);
    });
  });

  it('nos formulários, o PIN só aceita números', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ address, page }) => {
      await enterWithPin(page, address, 'Loja', PIN);
      await page.goto(`${address}/ajustes/pin`);
      const current = page.getByLabel('PIN atual');
      await current.click();
      await page.keyboard.type('a2b5', { delay: 70 });
      expect(await current.inputValue()).toBe('25');
    });
  });

  it('"PIN trocado." sai da tela ao digitar outro', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ address, page }) => {
      await enterWithPin(page, address, 'Loja', PIN);
      await page.goto(`${address}/ajustes/pin`);
      await page.getByLabel('PIN atual').fill(PIN);
      await page.getByLabel('PIN novo (4 números)').fill('1357');
      await page.getByLabel('Repita o PIN novo').fill('1357');
      await page.getByRole('button', { name: 'Trocar PIN' }).click();
      const done = page.getByText('PIN trocado.');
      await done.waitFor();
      await page.getByLabel('PIN atual').fill('1');
      expect(await done.count()).toBe(0);
    });
  });

  it('a rede falha na hora de abrir: diz, e o teclado aparece quando ela volta', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ address, page }) => {
      await page.route('**/api/session/users', (route) => route.abort());
      await page.goto(address);
      await page.getByText('Sem conexão com o servidor').waitFor();
      await page.unroute('**/api/session/users');
      await pinPad(page).waitFor(SOON);
      expect(await page.getByText('Sem conexão com o servidor').count()).toBe(0);
      await page.keyboard.type(PIN);
      await menu(page).waitFor();
    });
  });
});

describe('o segundo usuário, criado em outro computador', () => {
  it('na tela do PIN, os nomes aparecem', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ ctx, address, page }) => {
      await page.goto(address);
      await page.getByText('Digite o PIN para entrar.').waitFor();
      await addUser(ctx, 'Maria', 'owner', '1234');
      await comeBack(page);
      await page.getByText('Quem está usando?').waitFor(SOON);
      await page.getByText('Maria', { exact: true }).click();
      await pinPad(page).waitFor();
      await page.keyboard.type('1234');
      await menu(page).waitFor();
    });
  });

  it('com alguém dentro, aparece o botão de trocar; e o acesso que mudou vale na hora', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ ctx, address, page }) => {
      await enterWithPin(page, address, 'Loja', PIN);
      const maria = await addUser(ctx, 'Maria', 'admin', '1234');
      await comeBack(page);
      await menu(page).getByRole('button', { name: 'Loja' }).waitFor(SOON);
      // Loja vira dono: Backup, Usuários e Histórico saem do menu dela.
      await openArea(page, 'Ajustes');
      await page.getByRole('link', { name: 'Usuários' }).waitFor();
      const db = ctx.database.current;
      const actor = { userId: maria, name: 'Maria' };
      updateUser(db, 1, { role: 'owner' }, actor, ctx.clock.time);
      await comeBack(page);
      const users = page.getByRole('link', { name: 'Usuários' });
      await expect.poll(() => users.count(), SOON).toBe(0);
    });
  });
});

describe('trocar de usuário (F12)', () => {
  const two: [string, 'admin' | 'owner', string][] = [
    ['Loja', 'admin', PIN],
    ['Maria', 'owner', '1234'],
  ];

  it('com outra janela aberta, o Esc fecha só a troca; o que foi digitado fica', async () => {
    await withStore(two, async ({ ctx, address, page }) => {
      const db = ctx.database.current;
      openCash(db, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, ctx.clock.time);
      await enterWithPin(page, address, 'Loja', PIN, true);
      await openArea(page, 'Caixa');
      await page.getByRole('button', { name: 'Retirar dinheiro' }).click();
      const amount = page.getByLabel('Valor');
      await amount.fill('50');
      await page.keyboard.press('F12');
      await page.getByRole('dialog', { name: 'Trocar usuário' }).waitFor();
      await page.keyboard.press('Escape');
      await expect.poll(() => page.getByRole('dialog').count()).toBe(1);
      expect(await amount.inputValue()).toBe('50');
    });
  });

  it('com algo por salvar, avisa antes que se perde', async () => {
    await withStore(two, async ({ ctx, address, page }) => {
      const id = product(ctx.database.current, 'Água 500ml', null, 500, 20_000, 'AGUA');
      await enterWithPin(page, address, 'Loja', PIN, true);
      const warning = page.getByText('Trocando de usuário, isso se perde.');
      await page.goto(`${address}/produtos/${String(id)}`);
      const name = page.getByLabel('Nome', { exact: true });
      await name.waitFor();
      await page.keyboard.press('F12');
      const dialog = page.getByRole('dialog', { name: 'Trocar usuário' });
      await dialog.waitFor();
      expect(await warning.count()).toBe(0);
      await page.keyboard.press('Escape');
      await name.fill('Água mineral 500ml');
      await page.keyboard.press('F12');
      await dialog.waitFor();
      expect(await warning.isVisible()).toBe(true);
    });
  });

  it('o "Fechar" não encosta no primeiro nome', async () => {
    await withStore(two, async ({ address, page }) => {
      await enterWithPin(page, address, 'Loja', PIN, true);
      await page.keyboard.press('F12');
      const first = await page.locator('.user-button').first().boundingBox();
      const close = await page.getByRole('button', { name: /^Fechar/ }).boundingBox();
      const gap = (first?.y ?? 0) - ((close?.y ?? 0) + (close?.height ?? 0));
      expect(gap).toBeGreaterThanOrEqual(10);
    });
  });

  it('nome comprido cabe no menu e na lista de vendas', async () => {
    const long = 'Conveniênciadafamíliadaesquinadobairroxx'.slice(0, 40);
    await withStore([[long, 'admin', PIN], ...two.slice(1)], async ({ ctx, address, page }) => {
      const db = ctx.database.current;
      const now = ctx.clock.time;
      const productId = product(db, 'Água 500ml', null, 500, 20_000, 'AGUA');
      stockIn(db, productId, 'AGUA', 20, 4000, now);
      const actor = { userId: 1, name: long };
      openCash(db, { openingFloatCents: 10_000 }, actor, now);
      const lines = [{ productId, code: 'AGUA', packs: 1, unitPriceCents: 500 }];
      const payments = [{ method: 'pix' as const, amountCents: 500 }];
      finalizeSale(db, { clientId: 'venda-nome-0001', lines, payments }, actor, now);

      await enterWithPin(page, address, long, PIN, true);
      /** Quanto o que há em `inside` passa, à direita, de `box`. */
      const over = async (inside: string, box: string): Promise<number> =>
        Number(
          await page.evaluate(
            `Math.max(...[...document.querySelectorAll('${inside}')].map((e) => ` +
              `e.getBoundingClientRect().right - e.closest('${box}').getBoundingClientRect().right))`,
          ),
        );
      expect(await over('.rail *', '.rail')).toBeLessThanOrEqual(0);
      await openArea(page, 'Caixa');
      await page.getByRole('cell', { name: '5,00' }).waitFor();
      expect(await over('.table td', '.card')).toBeLessThanOrEqual(0);
    });
  });
});

describe('sair', () => {
  it('sem rede, diz que não saiu; depois de sair, quem entra começa no Início', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ address, page }) => {
      await enterWithPin(page, address, 'Loja', PIN);
      await openArea(page, 'Ajustes');
      const leave = page.getByRole('button', { name: 'Sair', exact: true });
      await page.route('**/api/session/logout', (route) => route.abort());
      await leave.click();
      await page.getByText('Sem conexão com o servidor. Tente de novo.').waitFor();
      await page.unroute('**/api/session/logout');
      await leave.click();
      await pinPad(page).waitFor();
      await page.keyboard.type(PIN);
      await menu(page).waitFor();
      expect(new URL(page.url()).pathname).toBe('/');
    });
  });

  it('com algo por salvar, pergunta antes', async () => {
    await withStore([['Loja', 'admin', PIN]], async ({ address, page }) => {
      await enterWithPin(page, address, 'Loja', PIN);
      await openArea(page, 'Ajustes');
      await page.getByLabel(/^Avisar/).fill('20');
      const leave = page.getByRole('button', { name: 'Sair', exact: true });
      await leave.click();
      await page.getByRole('button', { name: 'Continuar aqui' }).click();
      expect(await page.getByLabel(/^Avisar/).inputValue()).toBe('20');
      await leave.click();
      await page.getByRole('button', { name: 'Sair sem salvar' }).click();
      await pinPad(page).waitFor();
    });
  });
});
