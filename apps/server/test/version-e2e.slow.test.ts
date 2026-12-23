// Servidor atualizado com a tela aberta: ela se atualiza sozinha, mas nunca no meio do
// que a pessoa está fazendo.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { useEdge } from './helpers/edge.ts';
import { openSalePage, press, typeInSale } from './helpers/sale-page.ts';

const BEER = { name: 'Cerveja Pilsen 350ml', code: '7890194101019', priceCents: 600, units: 50 };

const edge = useEdge();

/** O servidor passa a dizer que é de outra versão. */
async function updateServer(page: Page): Promise<void> {
  await page.route('**/api/health', async (route) => {
    const response = await route.fetch();
    const health = (await response.json()) as object;
    await route.fulfill({ response, json: { ...health, version: '9.9.9' } });
  });
  await page.getByText('Versão nova (9.9.9).').waitFor();
}

describe('versão nova com a tela aberta (Edge)', () => {
  it('não recarrega com o troco na tela nem com uma janela aberta', async () => {
    const { page } = await openSalePage(edge, [BEER]);
    try {
      await page.clock.install();
      await page.reload();
      await page.getByLabel('Código do produto').waitFor();
      await page.evaluate('window.antes = true');
      const reloaded = async (): Promise<boolean> =>
        !(await page.evaluate('window.antes === true'));

      await updateServer(page);
      await typeInSale(page, BEER.code);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').fill('20');
      await press(page, 'F6', 'Enter');
      await page.getByText('R$ 14,00').first().waitFor();
      await page.clock.runFor(20_000);
      await page.waitForTimeout(300);
      expect(await reloaded()).toBe(false);
      await page.getByText('R$ 14,00').first().waitFor();

      // Uma janela aberta também segura, mesmo parada.
      await page.getByRole('link', { name: 'Caixa' }).click();
      await page.getByRole('button', { name: 'Retirar dinheiro' }).click();
      await page.getByRole('dialog', { name: 'Retirar dinheiro' }).waitFor();
      await page.clock.runFor(60_000);
      await page.waitForTimeout(300);
      expect(await reloaded()).toBe(false);
      await page.getByRole('button', { name: 'Voltar' }).click();
      await page.clock.runFor(20_000);
      await page.waitForTimeout(300);
      expect(await reloaded()).toBe(false);
      await page.clock.runFor(15_000);
      await expect.poll(reloaded, { timeout: 5000 }).toBe(true);
      await page.getByRole('heading', { name: 'Caixa aberto' }).waitFor();
      expect(await page.getByText('Versão nova').count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});
