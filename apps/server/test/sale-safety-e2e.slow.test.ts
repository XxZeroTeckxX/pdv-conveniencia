// A venda no Edge do Windows quando algo dá errado entre a tela e o servidor: a
// resposta que se perde, a sessão que cai, o erro que se repete, duas abas. Uma venda entra
// uma vez só, e nunca some.
import type { Locator, Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { closeCash, openCash } from '../src/cash/sessions.ts';
import { newTab, openArea, readBarcode, useEdge } from './helpers/edge.ts';
import {
  cartRows,
  openSalePage,
  PIN,
  press,
  recordedSales,
  typeInSale,
  type SalePage,
} from './helpers/sale-page.ts';
import type { AuthApp } from './helpers/auth-app.ts';

const BEER = { name: 'Cerveja Pilsen 350ml', code: '7890194101019', priceCents: 600, units: 50 };
const ICE = { name: 'Gelo em Cubo 5kg', code: '7891000100103', priceCents: 1500, units: 20 };
const SALES = '**/api/sales';

const edge = useEdge();

/**
 * Passa a desviar os pedidos da página, e só volta quando o desvio já vale. O `page.route` volta um
 * instante antes: com o PC ocupado, a venda enviada logo em seguida ainda ia direto ao servidor, e
 * entrava quando o teste queria segurar ou recusar.
 */
async function interceptRequests(page: Page): Promise<void> {
  await page.route('**/desvio-de-teste', (route) => route.abort());
  const goesDirect = (): Promise<boolean> =>
    page.evaluate(() =>
      fetch('/desvio-de-teste').then(
        () => true,
        () => false,
      ),
    );
  while (await goesDirect()) await page.waitForTimeout(10);
}

async function openStore(): Promise<SalePage> {
  const store = await openSalePage(edge, [BEER, ICE]);
  await interceptRequests(store.page);
  return store;
}

/** Põe o produto e deixa o pagamento em dinheiro pronto para concluir. */
async function readyToFinish(page: Page): Promise<void> {
  await typeInSale(page, BEER.code);
  await page.getByRole('region', { name: 'Produtos da venda' }).waitFor();
  await press(page, 'F4');
  await page.getByLabel('Valor recebido').waitFor();
  await press(page, 'F6');
}

/** Segura a gravação da venda até chamar o que devolve. */
async function holdSales(page: Page): Promise<() => void> {
  let release = (): void => undefined;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(SALES, async (route) => {
    await slow;
    await route.continue();
  });
  return release;
}

/** O servidor responde sempre com erro, sem gravar. */
const failSales = (page: Page): Promise<unknown> =>
  page.route(SALES, (route) =>
    route.fulfill({ status: 500, json: { code: 'ERROR', message: 'Erro interno.' } }),
  );

/** Outro computador fecha o caixa. */
function closeElsewhere(ctx: AuthApp): void {
  const checked = { pix: null, debit: null, credit: null };
  const count = { notes: { '10000': 1 }, coinsCents: 0 };
  const input = { count, leftInDrawerCents: 10_000, checked, note: null };
  closeCash(ctx.database.current, input, SYSTEM_ACTOR, ctx.clock.time);
}

const confirming = (page: Page): Locator => page.getByRole('dialog', { name: 'Confirmando venda' });
const stuck = (page: Page): Locator => page.getByRole('dialog', { name: 'Venda não confirmada' });
const asideList = (page: Page): Locator =>
  page.getByRole('region', { name: 'Vendas para conferir' });
const WAITS = '1 produto já passado espera esta venda terminar.';

/** Recebe em dinheiro o que está na tela. */
async function finish(page: Page): Promise<void> {
  await press(page, 'F4');
  await page.getByLabel('Valor recebido').waitFor();
  await press(page, 'F6', 'Enter');
}

describe('a venda que volta para a tela ou fica para depois (Edge)', () => {
  it('o produto do próximo cliente não entra na venda que voltou', async () => {
    const { ctx, page, productIds } = await openStore();
    try {
      await readyToFinish(page);
      const release = await holdSales(page);
      await press(page, 'Enter');
      await confirming(page).waitFor();
      await readBarcode(page, ICE.code);
      await confirming(page).getByText(WAITS).waitFor();
      // Outro computador muda o preço: a venda volta ao pagamento, e a pessoa ao carrinho.
      ctx.database.current
        .prepare('UPDATE products SET price_cents = 700 WHERE id = ?')
        .run(productIds[0] ?? 0);
      release();
      await page.getByText('O preço mudou. O total agora é').waitFor();
      await press(page, 'Escape');
      await page.waitForTimeout(300);
      expect(await cartRows(page).count()).toBe(1);
      await page.getByText(WAITS).waitFor();
      // Recarregar não perde nem mistura.
      await page.reload();
      await page.getByText(WAITS).waitFor();
      await page.waitForTimeout(300);
      expect(await cartRows(page).innerText()).toContain('Cerveja');
      // Recebida a venda, o gelo entra sozinho na próxima.
      await finish(page);
      await page.getByText('Venda nº 1 concluída.').waitFor();
      await expect.poll(() => cartRows(page).count()).toBe(1);
      expect(await cartRows(page).innerText()).toContain('Gelo');
      expect(await page.getByText(WAITS).count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a guardada para conferir não some com a venda do próximo cliente', async () => {
    const { ctx, page } = await openStore();
    try {
      await readyToFinish(page);
      await failSales(page);
      await press(page, 'Enter');
      await stuck(page)
        .getByRole('button', { name: 'Guardar para conferir' })
        .click({ timeout: 15_000 });
      await page.unroute(SALES);
      await asideList(page).getByText('1 × Cerveja Pilsen 350ml').waitFor();
      expect(await cartRows(page).count()).toBe(0);

      await typeInSale(page, ICE.code);
      await finish(page);
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      await asideList(page).getByRole('button', { name: 'Enviar de novo' }).click();
      await page.getByText('Venda gravada agora: nº 2.').waitFor();
      expect(recordedSales(ctx)).toBe(2);
      expect(await asideList(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a tela de antes não grava sozinha no caixa do dia seguinte', async () => {
    const { ctx, page } = await openStore();
    try {
      await readyToFinish(page);
      await page.route(SALES, (route) => route.abort('connectionrefused'));
      await press(page, 'Enter');
      await confirming(page).waitFor();
      await page.goBack();
      await page.getByText('Uma venda de R$ 6,00 ainda não foi gravada.').waitFor();
      // Sem rede; no outro computador, o caixa fecha, e abre o do dia seguinte.
      closeElsewhere(ctx);
      const tomorrow = new Date(ctx.clock.time.getTime() + 24 * 3_600_000);
      openCash(ctx.database.current, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, tomorrow);
      await page.getByRole('link', { name: 'Gravar agora' }).click();
      const ask = page.getByRole('dialog', { name: 'Venda pendente' });
      await ask.waitFor();
      await page.unroute(SALES);
      await page.waitForTimeout(4500);
      expect(recordedSales(ctx)).toBe(0);
      await ask.getByRole('button', { name: 'Enviar agora' }).click();
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      expect(recordedSales(ctx)).toBe(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a venda que outra aba gravou não volta como nova', async () => {
    const { ctx, page, address } = await openStore();
    try {
      await readyToFinish(page);
      await failSales(page);
      await press(page, 'Enter');
      await stuck(page).waitFor({ timeout: 15_000 });
      const other = await newTab(page, `${address}/venda`);
      await other.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      await page.getByText('Esta venda já teve resposta: veja em Últimas vendas').waitFor();
      expect(await stuck(page).count()).toBe(0);
      expect(await cartRows(page).count()).toBe(0);
      expect(recordedSales(ctx)).toBe(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('recusada depois de a pessoa sair de Vender: fica para conferir', async () => {
    const { ctx, page } = await openStore();
    try {
      await readyToFinish(page);
      const release = await holdSales(page);
      await press(page, 'Enter');
      await confirming(page).waitFor();
      await page.goBack();
      closeElsewhere(ctx);
      release();
      await page.getByText('Há 1 venda para conferir.').waitFor();
      await page.getByRole('link', { name: 'Conferir em Vender' }).click();
      await asideList(page).getByText('1 × Cerveja Pilsen 350ml').waitFor();
      expect(await cartRows(page).count()).toBe(0);
      expect(recordedSales(ctx)).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('leituras que esperam sobrevivem ao recarregar, e a que falhou fica escrita', async () => {
    const { page } = await openStore();
    try {
      await readyToFinish(page);
      await page.route(SALES, (route) => route.abort('connectionrefused'));
      await press(page, 'Enter');
      await confirming(page).waitFor();
      await readBarcode(page, ICE.code);
      await confirming(page).getByText(WAITS).waitFor();
      await page.reload();
      await page.unroute(SALES);
      await page.getByText('Venda nº 1 concluída.').waitFor({ timeout: 15_000 });
      await expect.poll(() => cartRows(page).count()).toBe(1);
      expect(await cartRows(page).innerText()).toContain('Gelo');

      // O QR Code da embalagem, e logo o produto seguinte: a primeira leitura não some calada.
      await readBarcode(page, 'https://exemplo.com.br/p/123456789');
      await readBarcode(page, BEER.code);
      await expect.poll(() => cartRows(page).count()).toBe(2);
      const missed = page.getByText('Uma leitura não entrou:');
      await missed.getByText('Confira se falta algum produto e tecle Enter.').waitFor();
      await press(page, 'Enter');
      expect(await missed.count()).toBe(0);
      expect(await cartRows(page).count()).toBe(2);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('pendente de outro dia, recusada: a lista diz o dia em que foi feita', async () => {
    const { ctx, page, productIds } = await openStore();
    try {
      const pending = {
        clientId: '6f1f6a52-0c1e-4c53-9d2f-2f6f0a1b2c3d',
        lines: [{ productId: productIds[0], code: BEER.code, packs: 1, unitPriceCents: 600 }],
        payments: [{ method: 'cash', amountCents: 600 }],
        expectedTotalCents: 600,
        savedAt: '2026-12-19T22:00:00.000Z',
        businessDate: '2026-12-19',
      };
      await page.evaluate(
        `localStorage.setItem('pdv.vendaPendente', '${JSON.stringify(pending)}')`,
      );
      ctx.database.current
        .prepare('UPDATE products SET active = 0 WHERE id = ?')
        .run(productIds[0] ?? 0);
      await page.reload();
      await page.getByRole('button', { name: 'Enviar agora' }).click();
      const why = page.getByText('Uma venda não entrou e ficou para conferir.');
      await why.waitFor();
      expect(await why.innerText()).not.toContain('Linha');
      expect(await asideList(page).innerText()).toContain('19/12, 19:00');
    } finally {
      await page.close();
    }
  });

  it('duas abas: a que só acompanha não apaga o que a outra acabou de pôr', async () => {
    const { page, address } = await openStore();
    const other = await newTab(page, `${address}/venda`);
    try {
      await other.getByLabel('Código do produto').waitFor();
      const session = await other.context().newCDPSession(other);
      await session.send('Emulation.setCPUThrottlingRate', { rate: 10 });
      await page.evaluate(`(async () => {
        const key = (name) => document.activeElement.dispatchEvent(
          new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
        // Uma atrás da outra, no tempo de a outra aba ler o carrinho e se desenhar.
        for (let turn = 0; turn < 40; turn += 1) {
          for (const name of [...(turn % 2 ? '${ICE.code}' : '${BEER.code}'), 'Enter']) key(name);
          await new Promise((resolve) => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = resolve;
            port2.postMessage(0);
          });
        }
      })()`);
      for (const tab of [page, other]) {
        await expect
          .poll(() => tab.getByRole('region', { name: 'Total da venda' }).innerText(), {
            timeout: 5000,
          })
          .toContain('40 itens');
        await tab.waitForTimeout(300);
        expect(await tab.getByRole('region', { name: 'Total da venda' }).innerText()).toContain(
          '40 itens',
        );
      }
    } finally {
      await page.close();
    }
  });
});

describe('uma venda entra uma vez só (Edge)', () => {
  it('sessão que cai no reenvio: depois do PIN, é a mesma venda', async () => {
    const { ctx, page } = await openStore();
    try {
      await readyToFinish(page);
      // O servidor grava, a resposta se perde, e no reenvio a sessão já não existe mais.
      await page.route(
        SALES,
        async (route) => {
          await route.fetch();
          await page.context().clearCookies();
          await route.abort('connectionreset');
        },
        { times: 1 },
      );
      await press(page, 'Enter');
      await page.getByLabel('PIN de Loja', { exact: true }).waitFor();
      await page.keyboard.type(PIN);

      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      expect(await cartRows(page).count()).toBe(0);
      expect(recordedSales(ctx)).toBe(1);
    } finally {
      await page.close();
    }
  });

  it('erro que se repete: "Enviar de novo" acha a venda que já entrou', async () => {
    const { ctx, page } = await openStore();
    try {
      await readyToFinish(page);
      // O servidor gravou, e a resposta é sempre um erro.
      let first = true;
      await page.route(SALES, async (route) => {
        if (first) {
          first = false;
          await route.fetch();
        }
        await route.fulfill({ status: 500, json: { code: 'ERROR', message: 'Erro interno.' } });
      });
      await press(page, 'Enter');
      const stuck = page.getByRole('dialog', { name: 'Venda não confirmada' });
      await stuck.waitFor({ timeout: 15_000 });
      await stuck.getByRole('button', { name: 'Guardar para conferir' }).click();

      // A mensagem manda olhar "Últimas vendas", e a venda que entrou está lá.
      const latest = page.getByRole('region', { name: 'Últimas vendas' });
      await expect.poll(() => latest.getByRole('row').count(), { timeout: 5000 }).toBe(1);
      const aside = page.getByRole('region', { name: 'Vendas para conferir' });
      expect(await aside.innerText()).toContain('1 × Cerveja Pilsen 350ml');

      await page.unroute(SALES);
      await aside.getByRole('button', { name: 'Enviar de novo' }).click();
      await page.getByText('A venda já tinha entrado: é a nº 1.').waitFor();
      expect(await aside.count()).toBe(0);
      expect(await cartRows(page).count()).toBe(0);
      expect(recordedSales(ctx)).toBe(1);
    } finally {
      await page.close();
    }
  });

  it('duas abas com o mesmo carrinho fazem uma venda só', async () => {
    const { ctx, page, address } = await openStore();
    const other = await newTab(page, `${address}/venda`);
    try {
      await typeInSale(page, BEER.code);
      await expect.poll(() => cartRows(other).count(), { timeout: 5000 }).toBe(1);
      for (const tab of [page, other]) {
        await press(tab, 'F4');
        await tab.getByLabel('Valor recebido').waitFor();
      }
      await press(page, 'F6', 'Enter');
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      await other.getByText('Esta venda foi concluída ou limpa em outra aba.').waitFor();
      expect(await cartRows(other).count()).toBe(0);

      // As duas concluindo ao mesmo tempo: a segunda recebe a mesma venda.
      await typeInSale(page, BEER.code);
      await expect.poll(() => cartRows(other).count(), { timeout: 5000 }).toBe(1);
      for (const tab of [page, other]) {
        await press(tab, 'F4');
        await tab.getByLabel('Valor recebido').waitFor();
        await press(tab, 'F6');
      }
      await Promise.all([press(page, 'Enter'), press(other, 'Enter')]);
      for (const tab of [page, other]) {
        await tab.getByRole('heading', { name: 'Venda nº 2 concluída' }).waitFor();
        expect(await cartRows(tab).count()).toBe(0);
      }
      expect(recordedSales(ctx)).toBe(2);
    } finally {
      await page.close();
    }
  });

  it('"Enviar de novo" não leva o produto passado depois', async () => {
    const { ctx, page } = await openStore();
    const onlyIce = async (): Promise<void> => {
      await expect.poll(() => cartRows(page).count(), { timeout: 5000 }).toBe(1);
      expect(await cartRows(page).innerText()).toContain('Gelo');
    };
    try {
      await readyToFinish(page);
      await failSales(page);
      await press(page, 'Enter');
      await page.getByRole('button', { name: 'Guardar para conferir' }).click({ timeout: 15_000 });
      await page.unroute(SALES);
      await typeInSale(page, ICE.code);
      await onlyIce();
      await asideList(page).getByRole('button', { name: 'Enviar de novo' }).click();
      await page.getByText('Venda gravada agora: nº 1.').waitFor();
      await onlyIce();
      await finish(page);
      await page.getByRole('heading', { name: 'Venda nº 2 concluída' }).waitFor();
      expect(recordedSales(ctx)).toBe(2);
    } finally {
      await page.close();
    }
  }, 90_000);

  it('gravada com menos produtos: na tela fica só o que não estava nela', async () => {
    const { ctx, page, address } = await openStore();
    try {
      await readyToFinish(page);
      // O servidor grava a cerveja, a resposta demora, e outra aba põe o gelo e recebe tudo.
      let answer = (): void => undefined;
      const slow = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await page.route(SALES, async (route) => {
        const response = await route.fetch();
        await slow;
        await route.fulfill({ response });
      });
      const other = await newTab(page, `${address}/ajuda`);
      await press(page, 'Enter');
      await expect.poll(() => recordedSales(ctx), { timeout: 5000 }).toBe(1);
      // (Sem a pendente, a outra aba não a envia sozinha ao abrir Vender.)
      await other.evaluate(`localStorage.removeItem('pdv.vendaPendente')`);
      await openArea(other, 'Vender');
      await typeInSale(other, ICE.code);
      await expect.poll(() => cartRows(other).count()).toBe(2);
      await finish(other);
      await other.getByText('é a nº 1. Confira em Últimas vendas. Na tela ficou só').waitFor();
      await expect.poll(() => cartRows(other).count()).toBe(1);
      expect(await cartRows(other).innerText()).toContain('Gelo');
      answer();
      expect(recordedSales(ctx)).toBe(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a resposta de "Enviar de novo" não fecha o "Produto novo"', async () => {
    const { ctx, page, productIds } = await openStore();
    try {
      const line = { productId: productIds[0], code: BEER.code, packs: 1, unitPriceCents: 600 };
      const request = {
        clientId: '6f1f6a52-0c1e-4c53-9d2f-2f6f0a1b2c3d',
        lines: [line],
        payments: [{ method: 'cash', amountCents: 600 }],
        expectedTotalCents: 600,
      };
      const at = ctx.clock.time.toISOString();
      const kept = { request, savedAt: at, businessDate: null, setAsideAt: at };
      await page.evaluate(
        `localStorage.setItem('pdv.vendasParaConferir', '${JSON.stringify([kept])}')`,
      );
      await page.reload();
      let answer = (): void => undefined;
      const slow = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await page.route(SALES, async (route) => {
        await slow;
        await route.continue();
      });
      const aside = page.getByRole('region', { name: 'Vendas para conferir' });
      await aside.getByRole('button', { name: 'Enviar de novo' }).click();
      await readBarcode(page, '7899999999999');
      const name = page.getByRole('dialog', { name: 'Cadastro rápido' }).getByLabel('Nome');
      await name.fill('Refrigerante');
      answer();
      await expect.poll(() => recordedSales(ctx), { timeout: 5000 }).toBe(1);
      await page.waitForTimeout(300);
      expect(await name.inputValue()).toBe('Refrigerante');
    } finally {
      await page.close();
    }
  });

  it('produto passado em outra aba com a venda gravando fica nas duas', async () => {
    const { ctx, page, address } = await openStore();
    const other = await newTab(page, `${address}/venda`);
    try {
      await readyToFinish(page);
      await expect.poll(() => cartRows(other).count(), { timeout: 5000 }).toBe(1);
      let release: () => void = () => undefined;
      const slow = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(SALES, async (route) => {
        await slow;
        await route.continue();
      });
      await press(page, 'Enter');
      await page.getByRole('dialog', { name: 'Confirmando venda' }).waitFor();
      await typeInSale(other, ICE.code);
      await expect.poll(() => cartRows(other).count()).toBe(2);
      release();
      await page.getByText('Venda nº 1 concluída.').waitFor();
      for (const tab of [page, other]) {
        await expect.poll(() => cartRows(tab).count(), { timeout: 5000 }).toBe(1);
        expect(await cartRows(tab).innerText()).toContain('Gelo');
      }
      expect(recordedSales(ctx)).toBe(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('servidor lento: o troco fica à vista com o próximo produto na tela', async () => {
    const { page } = await openStore();
    try {
      await typeInSale(page, BEER.code);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await page.keyboard.type('50');
      await press(page, 'F6');
      let release: () => void = () => undefined;
      const slow = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(SALES, async (route) => {
        await slow;
        await route.continue();
      });
      await press(page, 'Enter');
      const confirming = page.getByRole('dialog', { name: 'Confirmando venda' });
      await confirming.getByText(/^R\$\s44,00$/).waitFor();
      await readBarcode(page, ICE.code);
      release();
      await expect.poll(() => cartRows(page).count(), { timeout: 5000 }).toBe(1);
      const done = page.getByText(/^Venda nº 1 concluída\. Troco R\$\s44,00\.$/);
      await done.waitFor();
      // Continua até receber a venda seguinte.
      await readBarcode(page, BEER.code);
      await expect.poll(() => cartRows(page).count()).toBe(2);
      expect(await done.count()).toBe(1);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      expect(await done.count()).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('a venda pendente aparece fora de Vender, e um clique a grava', async () => {
    const { ctx, page, address } = await openStore();
    try {
      await readyToFinish(page);
      await page.route(SALES, (route) => route.abort('connectionrefused'));
      await press(page, 'Enter');
      await page.getByRole('dialog', { name: 'Confirmando venda' }).waitFor();
      // O programa é fechado e aberto de novo, no Início; depois, a pessoa vai fechar o caixa.
      for (const place of ['', '/caixa/fechar']) {
        await page.goto(address + place);
        await page.getByText('Uma venda de R$ 6,00 ainda não foi gravada.').waitFor();
      }
      await page.unroute(SALES);
      await page.getByRole('link', { name: 'Gravar agora' }).click();
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      expect(recordedSales(ctx)).toBe(1);
      await openArea(page, 'Caixa');
      await page.getByRole('heading', { name: 'Vendas' }).waitFor();
      expect(await page.getByText('ainda não foi gravada').count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});
