// Início e Relatórios no Edge do Windows, como no dia a dia: depois da meia-noite, com a
// rede caindo e voltando, vendendo em outro computador com a tela aberta, clicando de novo no
// mesmo lugar, trocando de período e digitando data errada.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { closeCash, openCash } from '../src/cash/sessions.ts';
import { returnItems } from '../src/sales/returns.ts';
import { finalizeSale } from '../src/sales/sales.ts';
import { removeStock } from '../src/stock/adjustments.ts';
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
  agua: number;
  coca: number;
}

/** O tempo passa nos dois relógios: o do servidor e o do computador da tela. */
async function later({ ctx, page }: Pick<Store, 'ctx' | 'page'>, minutes: number): Promise<void> {
  ctx.clock.time = new Date(ctx.clock.time.getTime() + minutes * 60_000);
  await page.clock.setSystemTime(ctx.clock.time);
}

/** Loja com água (R$ 5,00, custou R$ 2,00) e Coca (R$ 6,00, custou R$ 3,00), 20 de cada. */
async function withStore(
  run: (store: Store) => Promise<void>,
  prepare?: (ctx: AuthApp) => void,
): Promise<void> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() } });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const db = ctx.database.current;
  const agua = product(db, 'Água 500ml', null, 500, 20_000, 'AGUA');
  const coca = product(db, 'Coca-Cola Lata', null, 600, 30_000, 'COCA');
  stockIn(db, agua, 'AGUA', 20, 4000);
  stockIn(db, coca, 'COCA', 20, 6000);
  prepare?.(ctx);
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const page = await edge.newPage();
  try {
    await page.clock.install({ time: ctx.clock.time });
    await enterWithPin(page, address, 'Loja', PIN);
    await run({ ctx, address, page, agua, coca });
  } finally {
    await page.close();
  }
}

function open(ctx: AuthApp): void {
  openCash(ctx.database.current, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, ctx.clock.time);
}

function close(ctx: AuthApp): void {
  closeCash(
    ctx.database.current,
    {
      count: { notes: { '10000': 1 }, coinsCents: 0 },
      leftInDrawerCents: 10_000,
      checked: { pix: null, debit: null, credit: null },
      note: null,
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
}

let sales = 0;
/** Vende em outro computador. */
function sell(ctx: AuthApp, productId: number, code: 'AGUA' | 'COCA', packs: number): number {
  sales += 1;
  const unitPriceCents = code === 'AGUA' ? 500 : 600;
  return finalizeSale(
    ctx.database.current,
    {
      clientId: `venda-relatorio-${String(sales).padStart(4, '0')}`,
      lines: [{ productId, code, packs, unitPriceCents }],
      payments: [{ method: 'cash', amountCents: packs * unitPriceCents }],
    },
    SYSTEM_ACTOR,
    ctx.clock.time,
  ).sale.id;
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
/** O valor de uma das barras da aba Lucro. */
const bar = (page: Page, label: string): Promise<string> =>
  page
    .getByRole('region', { name: 'A conta do lucro' })
    .locator('div', { hasText: label })
    .locator('strong')
    .innerText();
/** O período aceso. */
const lit = (page: Page): Promise<string[]> =>
  page
    .getByRole('group', { name: 'Período' })
    .locator('button[aria-pressed="true"]')
    .allInnerTexts();

/** A rede cai para os pedidos do endereço dado; a função devolvida a traz de volta. */
async function cutNetwork(page: Page, pattern = '**/api/**'): Promise<() => Promise<void>> {
  await page.route(pattern, (route) => route.abort('connectionrefused'));
  return () => page.unroute(pattern);
}

/** Voltar para a janela do sistema, depois de um tempo em outra. */
async function comeBack(page: Page): Promise<void> {
  await page.waitForTimeout(2100);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
}

describe('o dia de hoje (Edge)', () => {
  it('à 00:06, "Hoje" ainda é a noite do caixa, aberto ou recém-fechado', async () => {
    await withStore(async ({ ctx, address, page, agua }) => {
      open(ctx);
      sell(ctx, agua, 'AGUA', 1);
      await later({ ctx, page }, 6 * 60 + 6); // segunda, 00:06; a loja fecha à meia-noite
      await page.goto(`${address}/relatorios`);
      await button(page, 'Hoje').click();
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('5,00');
      close(ctx);
      await page.reload();
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('5,00');
      await page.goto(`${address}/caixa/anteriores`);
      await button(page, 'Hoje').click();
      await page.getByRole('link', { name: 'Domingo, 20/12', exact: true }).waitFor();
      await openArea(page, 'Início');
      await page.getByText('Vendido hoje').waitFor();
      // Com a tela aberta até de manhã, o dia já é outro.
      await page.goto(`${address}/relatorios?periodo=hoje`);
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('5,00');
      await later({ ctx, page }, 9 * 60);
      await comeBack(page);
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('0,00');
    });
  });

  it('de madrugada, o Início e Vender mandam reabrir, e o vendido fica à vista', async () => {
    await withStore(async ({ ctx, page, agua }) => {
      open(ctx);
      sell(ctx, agua, 'AGUA', 1);
      await later({ ctx, page }, 5 * 60 + 56); // domingo, 23:56; a loja fecha à meia-noite
      close(ctx);
      await later({ ctx, page }, 10);
      const hero = page.getByRole('region', { name: 'Vendido hoje' });
      await openArea(page, 'Início');
      await hero.getByText('caixa fechado às 23:56').waitFor();
      await hero.getByRole('link', { name: 'Ver o caixa' }).waitFor();
      await openArea(page, 'Vender');
      await page.getByRole('link', { name: 'Reabrir o caixa' }).waitFor();
      // Passado o prazo, o próximo passo é o caixa novo, e o vendido de hoje continua.
      await later({ ctx, page }, 60);
      await openArea(page, 'Início');
      await hero.getByRole('link', { name: 'Abrir o caixa' }).waitFor();
      await hero.getByText('5,00').waitFor();
      await openArea(page, 'Vender');
      await page.getByRole('link', { name: 'Abrir o caixa' }).waitFor();
      // De manhã, o dia já é outro.
      await later({ ctx, page }, 8 * 60);
      await openArea(page, 'Início');
      await page.getByText('Abra o caixa para começar a vender.').waitFor();
    });
  });

  it('a tela aberta acompanha a virada do dia', async () => {
    await withStore(async ({ ctx, address, page }) => {
      await page.goto(`${address}/relatorios`);
      await button(page, 'Escolher datas').click();
      await expect.poll(() => page.getByLabel('até').inputValue(), SOON).toBe('20/12/2026');
      await later({ ctx, page }, 6 * 60 + 30); // sem caixa, à 00:30 já é segunda
      await comeBack(page);
      await button(page, 'Ontem').click();
      await button(page, 'Escolher datas').click();
      await expect.poll(() => page.getByLabel('até').inputValue(), SOON).toBe('20/12/2026');
      await button(page, 'Hoje').click();
      await button(page, 'Escolher datas').click();
      expect(await page.getByLabel('até').inputValue()).toBe('21/12/2026');
    });
  });
});

describe('vendido sem custo (Edge)', () => {
  it('a tela diz que o lucro é menor e, no dia da entrada, que não é dinheiro perdido', async () => {
    await withStore(async ({ ctx, address, page }) => {
      const db = ctx.database.current;
      const gelo = product(db, 'Gelo 5kg', null, 800, 0, 'GELO');
      open(ctx);
      finalizeSale(
        db,
        {
          clientId: 'venda-sem-custo-0001',
          lines: [{ productId: gelo, code: 'GELO', packs: 6, unitPriceCents: 800 }],
          payments: [{ method: 'cash', amountCents: 4800 }],
        },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
      await page.goto(`${address}/relatorios?aba=lucro&periodo=hoje`);
      await page.getByText(/R\$\s48,00 são de produtos vendidos sem custo/).waitFor();
      await page.goto(`${address}/relatorios?aba=mais-vendidos&periodo=hoje`);
      const row = page.getByRole('row', { name: /Gelo 5kg/ });
      await row.getByText('Sem custo').waitFor();

      // O aviso tem um nome só, e diz o que fazer.
      await openArea(page, 'Início');
      await page.getByText('produto vendido sem estoque').waitFor();
      await page.goto(`${address}/produtos?ver=negative`);
      await button(page, 'Vendidos sem estoque · 1').waitFor();
      await page.getByText('Falta lançar a mercadoria em Entrada').waitFor();

      close(ctx);
      await later({ ctx, page }, 24 * 60);
      await enterWithPin(page, address, 'Loja', PIN);
      stockIn(db, gelo, 'GELO', 20, 14_400, ctx.clock.time);
      await page.goto(`${address}/relatorios?aba=lucro&periodo=hoje`);
      await page.getByRole('region', { name: 'Prejuízo de hoje' }).waitFor();
      await page.getByText(/Os R\$\s43,20 do acerto não são dinheiro perdido/).waitFor();
    });
  });
});

describe('Início e Relatórios sem rede (Edge)', () => {
  it('o Início diz que falta conexão e volta sozinho', async () => {
    await withStore(async ({ ctx, page, agua }) => {
      open(ctx);
      sell(ctx, agua, 'AGUA', 1);
      await openArea(page, 'Ajuda');
      const restore = await cutNetwork(page);
      await openArea(page, 'Início');
      await page.getByText('Sem conexão com o servidor. Tente de novo.').waitFor();
      await button(page, 'Tentar de novo').waitFor();
      await restore();
      await page.getByText('Vendido hoje').waitFor();
      await page.getByRole('heading', { name: 'Para resolver' }).waitFor();
      await expect.poll(() => page.getByText('Tente de novo').count(), SOON).toBe(0);
    });
  });

  it('só os avisos falharam: diz, em vez de parecer que não há nada vencido', async () => {
    await withStore(async ({ page }) => {
      await openArea(page, 'Ajuda');
      await cutNetwork(page, '**/api/stock/alerts');
      await openArea(page, 'Início');
      await page.getByText('Caixa fechado').waitFor();
      await button(page, 'Tentar de novo').waitFor();
      expect(await page.getByText('Tudo em dia').count()).toBe(0);
    });
  });

  it('o relatório tem o botão de tentar de novo, e ele funciona', async () => {
    await withStore(async ({ ctx, address, page, agua }) => {
      open(ctx);
      sell(ctx, agua, 'AGUA', 1);
      await page.goto(`${address}/relatorios`);
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('5,00');
      const restore = await cutNetwork(page, '**/api/reports/**');
      await button(page, 'Hoje').click();
      await button(page, 'Tentar de novo').waitFor();
      await restore();
      await button(page, 'Tentar de novo').click();
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('5,00');
      expect(await page.getByRole('alert').count()).toBe(0);
    });
  });
});

describe('telas que não ficam paradas (Edge)', () => {
  it('Início: a venda de outro computador aparece ao clicar de novo, e sozinha', async () => {
    await withStore(async ({ ctx, page, agua }) => {
      open(ctx);
      await openArea(page, 'Ajuda');
      await openArea(page, 'Início');
      await page.getByText('0 vendas').waitFor();
      sell(ctx, agua, 'AGUA', 1);
      await openArea(page, 'Início');
      await page.getByText('1 venda ·').waitFor();
      sell(ctx, agua, 'AGUA', 1);
      await comeBack(page);
      await page.getByText('2 vendas').waitFor();
    });
  });

  it('Relatórios e Caixa: clicar de novo no mesmo lugar busca outra vez', async () => {
    await withStore(async ({ ctx, address, page, agua }) => {
      open(ctx);
      sell(ctx, agua, 'AGUA', 1);
      await page.goto(`${address}/relatorios?aba=lucro&periodo=hoje`);
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('5,00');
      sell(ctx, agua, 'AGUA', 1);
      await button(page, 'Hoje').click();
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('10,00');
      sell(ctx, agua, 'AGUA', 1);
      await page.getByRole('link', { name: 'Lucro', exact: true }).click();
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('15,00');
      await openArea(page, 'Caixa');
      await page.getByText('3 vendas').waitFor();
      sell(ctx, agua, 'AGUA', 1);
      await openArea(page, 'Caixa');
      await page.getByText('4 vendas').waitFor();
      // Clicar de novo não enche o "voltar": dois passos levam a antes do Hoje.
      await page.goBack();
      await expect.poll(() => bar(page, 'Vendas'), SOON).toBe('20,00');
    });
  });
});

describe('o período escolhido (Edge)', () => {
  it('na segunda, "Esta semana" acende "Esta semana", com o título dela', async () => {
    await withStore(
      async ({ address, page }) => {
        await page.goto(`${address}/relatorios`);
        await button(page, 'Esta semana').click();
        await page.getByText('Lucro desta semana').waitFor();
        expect(await lit(page)).toEqual(['Esta semana']);
        // O período segue nas outras abas e volta com o "voltar" do navegador.
        await page.getByRole('link', { name: 'Vendas por dia', exact: true }).click();
        expect(await lit(page)).toEqual(['Esta semana']);
        await button(page, 'Hoje').click();
        // O período mora no endereço: a tela acende o botão novo logo depois do clique, e não nele.
        await expect.poll(() => lit(page), SOON).toEqual(['Hoje']);
        await page.goBack();
        await expect.poll(() => lit(page), SOON).toEqual(['Esta semana']);
        await page.goto(`${address}/caixa/anteriores`);
        await button(page, 'Esta semana').click();
        await expect.poll(() => lit(page), SOON).toEqual(['Esta semana']);
      },
      (ctx) => {
        ctx.clock.time = new Date('2026-12-21T21:00:00.000Z'); // segunda, às 18:00
      },
    );
  });

  it('data errada: diz qual, mostra de quando são os números e o aviso sai', async () => {
    await withStore(async ({ address, page }) => {
      await page.goto(`${address}/relatorios`);
      await button(page, 'Escolher datas').click();
      await page.getByLabel('De', { exact: true }).fill('31/02/2026');
      await button(page, 'Ver').click();
      await page.getByText('A data "31/02/2026" não existe. Use dd/mm/aaaa.').waitFor();
      await page.getByText('Mostrando 01/12/2026 a 20/12/2026').waitFor();
      await button(page, 'Este mês').click();
      await expect.poll(() => page.getByText('não existe').count(), SOON).toBe(0);
      await button(page, 'Escolher datas').click();
      await page.getByLabel('De', { exact: true }).fill('10/12');
      await page.getByLabel('até').fill('15/12');
      await button(page, 'Ver').click();
      await page.getByText('Lucro de 10/12/2026 a 15/12/2026').waitFor();
      expect(await page.getByText('Mostrando').count()).toBe(0);
      expect(await page.getByLabel('até').inputValue()).toBe('15/12/2026');
      // O cursor continua no botão, e não no começo da página.
      expect(await page.evaluate('document.activeElement.textContent')).toBe('Ver');
    });
  });

  it('a conta inteira continua aberta ao trocar de período', async () => {
    await withStore(async ({ address, page }) => {
      await page.goto(`${address}/relatorios`);
      await page.getByText('Ver a conta inteira').click();
      await page.getByText('Vendas pelo preço cheio').waitFor();
      await button(page, 'Ontem').click();
      await page.getByText('Lucro de ontem').waitFor();
      expect(await page.getByText('Vendas pelo preço cheio').isVisible()).toBe(true);
    });
  });
});

describe('Mais vendidos e as planilhas (Edge)', () => {
  it('a ordem é a do número que aparece, e volta como estava', async () => {
    await withStore(async ({ ctx, address, page, agua, coca }) => {
      open(ctx);
      sell(ctx, agua, 'AGUA', 2);
      const sale = sell(ctx, coca, 'COCA', 3);
      returnItems(
        ctx.database.current,
        sale,
        {
          reason: 'customer_gave_up',
          note: null,
          restock: true,
          lines: [{ lineNo: 1, qtyMilli: 2000 }],
          refunds: [{ method: 'cash', amountCents: 1200 }],
        },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
      const names = () => page.locator('tbody .row-link').allInnerTexts();
      await page.goto(`${address}/relatorios?aba=mais-vendidos`);
      await expect.poll(names, SOON).toEqual(['Água 500ml', 'Coca-Cola Lata']);
      const units = page.locator('tbody tr').nth(1).locator('td').nth(1);
      expect((await units.innerText()).split('\n')).toEqual(['1', 'já sem 2 devolvidas']);
      await page.getByRole('button', { name: 'Lucro (R$)' }).click();
      await page.getByRole('link', { name: 'Coca-Cola Lata', exact: true }).click();
      await page.getByRole('button', { name: 'Voltar', exact: true }).click();
      await page.getByRole('button', { name: 'Lucro (R$) ↓' }).waitFor();
    });
  });

  it('dia só com baixa: nenhuma venda, e não um produto com zero', async () => {
    await withStore(async ({ ctx, address, page, agua }) => {
      removeStock(
        ctx.database.current,
        { productId: agua, reason: 'loss', qtyMilli: 1000, note: null },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
      await page.goto(`${address}/relatorios?aba=mais-vendidos&periodo=hoje`);
      await page.getByText('Nenhuma venda no período.').waitFor();
    });
  });

  it('a planilha do estoque diz de que dia é', async () => {
    await withStore(async ({ address, page }) => {
      await page.goto(`${address}/relatorios?aba=estoque`);
      const download = page.waitForEvent('download');
      await button(page, 'Baixar planilha').click();
      expect((await download).suggestedFilename()).toBe('estoque_2026-12-20.csv');
    });
  });
});
