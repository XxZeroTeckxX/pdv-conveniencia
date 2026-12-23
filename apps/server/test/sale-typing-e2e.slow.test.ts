// Vender no Edge do Windows como quem erra: o que sobra no campo, a tecla repetida ou
// segurada, a tecla errada, o nome no lugar do código, muitos produtos, o produto que saiu de
// linha no meio da venda.
import type { Locator, Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { closeCash, openCash } from '../src/cash/sessions.ts';
import { createCombo } from '../src/promotions/promotions.ts';
import { getProduct, updateProduct } from '../src/products/products.ts';
import { returnItems } from '../src/sales/returns.ts';
import { updateSettings } from '../src/settings/settings.ts';
import { enterWithPin, openArea, readBarcode, useEdge } from './helpers/edge.ts';
import {
  cartRows,
  openSalePage,
  PIN,
  press,
  recordedSales,
  typeInSale,
  type SalePage,
  type SaleProduct,
} from './helpers/sale-page.ts';

const BEER = { name: 'Cerveja Pilsen 350ml', code: '7890194101019', priceCents: 600, units: 50 };
const ICE = { name: 'Gelo em Cubo 5kg', code: '7891000100103', priceCents: 1500, units: 20 };
const BREAD = { name: 'Pão de Queijo', code: 'PAO', priceCents: 450, units: 30 };
/** O código interno começa com a letra que limpa a venda. */
const SNACK = { name: 'Salgado Assado', code: 'SALG0001', priceCents: 700, units: 30 };

const edge = useEdge();
const openStore = (products: SaleProduct[] = [BEER, ICE, BREAD]): Promise<SalePage> =>
  openSalePage(edge, products);

const field = (page: Page): Locator => page.getByLabel('Código do produto');
const payment = (page: Page): Locator => page.getByRole('region', { name: 'Pagamento' });
const total = (page: Page): Locator => page.getByRole('region', { name: 'Total da venda' });
const askClear = (page: Page): Locator => page.getByRole('dialog', { name: 'Limpar a venda' });

/** O elemento está inteiro dentro da janela? */
async function onScreen(page: Page, target: Locator): Promise<boolean> {
  const box = await target.boundingBox();
  const height = page.viewportSize()?.height ?? 0;
  return box !== null && box.y >= 0 && box.y + box.height <= height;
}

describe('o que sobra no campo da venda', () => {
  it('"3*" vale para o produto escolhido no F2, e não para o próximo', async () => {
    const { page } = await openStore();
    try {
      await page.keyboard.type('3*');
      await press(page, 'F2');
      await page.getByRole('dialog', { name: 'Buscar produto' }).waitFor();
      await page.keyboard.type('gelo');
      await press(page, 'Enter');
      await expect.poll(() => cartRows(page).count()).toBe(1);
      await expect.poll(() => cartRows(page).nth(0).innerText()).toMatch(/Gelo em Cubo 5kg\s+3\s/);
      expect(await field(page).inputValue()).toBe('');

      // Desistiu do "3*" e foi receber: o próximo cliente começa do zero.
      await page.keyboard.type('3*');
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await press(page, 'F6', 'Enter');
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      expect(await field(page).inputValue()).toBe('');
      await readBarcode(page, BEER.code);
      await expect.poll(() => total(page).innerText()).toContain('6,00');
    } finally {
      await page.close();
    }
  });

  it('Esc apaga o que foi digitado, sem perguntar se limpa a venda', async () => {
    const { page } = await openStore();
    try {
      await typeInSale(page, BEER.code);
      await page.keyboard.type('789', { delay: 70 });
      await press(page, 'Escape');
      expect(await field(page).inputValue()).toBe('');
      expect(await askClear(page).count()).toBe(0);
      await press(page, 'Escape');
      await askClear(page).waitFor();
      await press(page, 'Escape');
      expect(await cartRows(page).count()).toBe(1);
    } finally {
      await page.close();
    }
  });
});

describe('a tecla e o texto errados', () => {
  it('Num Lock desligado: a vírgula não tira o produto, e a tela diz o que fazer', async () => {
    const { page } = await openStore();
    const session = await page.context().newCDPSession(page);
    const numpad = async (key: string, code: string, text?: string): Promise<void> => {
      const event = { key, code, location: 3 };
      await session.send('Input.dispatchKeyEvent', {
        type: text === undefined ? 'rawKeyDown' : 'keyDown',
        ...(text === undefined ? {} : { text }),
        ...event,
      });
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
      await page.waitForTimeout(80);
    };
    try {
      for (const { code } of [BEER, BREAD]) await typeInSale(page, code);
      await expect.poll(() => cartRows(page).count()).toBe(2);
      await numpad('End', 'Numpad1');
      await numpad('ArrowDown', 'Numpad2');
      await numpad('Delete', 'NumpadDecimal');
      const hint = page.getByText('Os números do canto do teclado estão desligados.');
      await hint.waitFor();
      expect(await cartRows(page).count()).toBe(2);
      // Ligado, o número entra, e a faixa sai.
      await numpad('5', 'Numpad5', '5');
      expect(await hint.count()).toBe(0);
      expect(await field(page).inputValue()).toBe('5');
    } finally {
      await page.close();
    }
  });

  it('"Limpar tudo?" não é respondida pelo leitor', async () => {
    const { page } = await openStore([BEER, SNACK]);
    try {
      await typeInSale(page, BEER.code);
      await expect.poll(() => cartRows(page).count()).toBe(1);
      await press(page, 'Escape');
      await askClear(page).waitFor();
      await readBarcode(page, SNACK.code);
      await expect.poll(() => cartRows(page).count()).toBe(2);
      // A pessoa, sim.
      await press(page, 'Escape');
      await askClear(page).waitFor();
      await press(page, 's');
      await expect.poll(() => cartRows(page).count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it('duas leituras no mesmo instante entram as duas', async () => {
    const { page } = await openStore();
    try {
      // Sem deixar a tela se desenhar entre uma e outra, como quando a fila de espera entra.
      await page.evaluate(`{
        const key = (name) => document.activeElement.dispatchEvent(
          new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
        for (const code of ['${BEER.code}', '${ICE.code}']) {
          for (const name of [...code, 'Enter']) key(name);
        }
      }`);
      await expect.poll(() => cartRows(page).count()).toBe(2);
    } finally {
      await page.close();
    }
  });

  it('Del segurado tira um produto só, e "Limpar tudo" tem volta', async () => {
    const { page } = await openStore();
    try {
      for (const { code } of [BEER, ICE, BREAD]) await typeInSale(page, code);
      await expect.poll(() => cartRows(page).count()).toBe(3);
      for (let repeat = 0; repeat < 6; repeat += 1) await page.keyboard.down('Delete');
      await page.keyboard.up('Delete');
      expect(await cartRows(page).count()).toBe(2);

      await press(page, 'Escape', 's');
      await page.getByText('Nenhum produto ainda.').waitFor();
      await press(page, 'Control+z');
      await expect.poll(() => cartRows(page).count()).toBe(2);
      // Pelo botão também.
      await press(page, 'Escape', 's');
      await page.getByRole('button', { name: 'Trazer a venda de volta' }).click();
      await expect.poll(() => cartRows(page).count()).toBe(2);
    } finally {
      await page.close();
    }
  });

  it('um nome digitado abre a busca; "3*" sozinho espera o produto', async () => {
    const { page } = await openStore();
    try {
      await typeInSale(page, 'queijo');
      await page.getByRole('option', { name: 'Pão de Queijo' }).waitFor();
      await press(page, 'Enter');
      await expect.poll(() => cartRows(page).count()).toBe(1);

      await page.keyboard.type('2*');
      await press(page, 'Enter');
      await page.getByText('Agora passe o produto: entram 2.').waitFor();
      await readBarcode(page, BEER.code);
      await expect.poll(() => cartRows(page).nth(1).innerText()).toMatch(/Pilsen 350ml\s+2\s/);

      // Um número curto não vira "Produto novo".
      await typeInSale(page, '50');
      await page.getByText('Nenhum produto com o código 50.').waitFor();
      expect(await page.getByRole('dialog').count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it('cadastro rápido: o aviso do código vem antes, e o Enter leva ao preço', async () => {
    const { page } = await openStore();
    try {
      await typeInSale(page, '3**');
      await page.getByText('Não entendi “3**”. Passe de novo.').waitFor();
      await readBarcode(page, '7894900011518');
      const register = page.getByRole('dialog', { name: 'Cadastro rápido' });
      await register.getByText(/dígito verificador/).waitFor();
      await page.keyboard.type('Bala de Mel', { delay: 70 });
      await press(page, 'Enter');
      await page.keyboard.type('5,50');
      expect(await register.getByLabel('Nome').inputValue()).toBe('Bala de Mel');
      expect(await register.getByLabel('Preço').inputValue()).toBe('5,50');
      // Com o cursor na categoria, o Enter também cadastra.
      await press(page, 'Tab', 'Enter');
      await expect.poll(() => cartRows(page).count()).toBe(1);
      // O erro de antes não volta depois do cadastro.
      expect(await page.getByText('Não entendi').count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});

describe('com "Não deixar vender" sem estoque', () => {
  it('o produto novo é cadastrado e não trava a venda; a Ajuda diz o mesmo', async () => {
    const { ctx, page } = await openStore();
    try {
      updateSettings(
        ctx.database.current,
        { stockPolicy: 'block', exportReminderDays: 3 },
        { ...SYSTEM_ACTOR, role: 'admin' },
        ctx.clock.time,
      );
      await typeInSale(page, BREAD.code);
      await expect.poll(() => cartRows(page).count()).toBe(1);
      await page.waitForTimeout(300);
      await readBarcode(page, '7894900011517');
      const register = page.getByRole('dialog', { name: 'Cadastro rápido' });
      await register.getByText('A loja não vende sem estoque').waitFor();
      await register.getByLabel('Nome').fill('Bala de Goma');
      await register.getByLabel('Preço').fill('1,00');
      await register.getByRole('button', { name: 'Cadastrar', exact: true }).click();
      await page
        .getByText('Bala de Goma foi cadastrado. Para vender, lance a mercadoria em Entrada.')
        .waitFor();
      expect(await cartRows(page).count()).toBe(1);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await press(page, 'Escape');
      await openArea(page, 'Ajuda');
      await page.getByText('tire o produto da venda, ou lance antes').waitFor();
      await page.getByText('Para vender, lance antes a mercadoria em Entrada.').waitFor();
      await page.getByText('A cada 3 dias, baixe').waitFor();
      expect(await page.getByText('pode vender').count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});

describe('pagamento com a mão pesada', () => {
  it('a mesma tecla duas vezes não apaga o troco', async () => {
    const { ctx, page } = await openStore();
    try {
      await typeInSale(page, `2*${BEER.code}`);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await page.keyboard.type('50');
      await press(page, 'F6', 'F6');
      await page.waitForTimeout(100);
      expect(await payment(page).innerText()).toMatch(/Troco\s+R\$\s38,00/);
      await press(page, 'Enter');
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      const paid = ctx.database.current
        .prepare('SELECT amount_cents AS paid, change_cents AS change FROM sale_payments')
        .get();
      expect(paid).toMatchObject({ change: 3800 });
    } finally {
      await page.close();
    }
  });

  it('o valor recusado é trocado pelo próximo, em vez de grudar', async () => {
    const { page } = await openStore();
    try {
      await typeInSale(page, `2*${BEER.code}`);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await page.keyboard.type('20');
      await press(page, 'F6');
      await page.keyboard.type('13'); // passa do total: R$ 12,00
      await press(page, 'F7');
      await payment(page).getByText('Pix e cartão não têm troco').waitFor();
      await page.keyboard.type('15');
      expect(await page.getByLabel('Valor recebido').inputValue()).toBe('15');
      expect(await payment(page).getByText('Pix e cartão não têm troco').count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it('o valor recusado direto do carrinho também é trocado', async () => {
    const { page } = await openStore();
    try {
      await typeInSale(page, BREAD.code);
      await page.keyboard.type('9');
      await press(page, 'F7');
      const refused = payment(page).getByText('Pix e cartão não têm troco');
      await refused.waitFor();
      await page.keyboard.type('5');
      expect(await page.getByLabel('Valor recebido').inputValue()).toBe('5');
      expect(await refused.count()).toBe(0);
      await press(page, 'F6');
      await expect.poll(() => payment(page).innerText()).toMatch(/Troco\s+R\$\s0,50/);
    } finally {
      await page.close();
    }
  });

  it('o texto que não é valor não vale como o total', async () => {
    const { page } = await openStore();
    try {
      await typeInSale(page, BREAD.code);
      await page.keyboard.type('5o');
      await press(page, 'F6');
      const refused = payment(page).getByText('Não entendi o valor. Digite assim: 12,50');
      await refused.waitFor();
      expect(await page.getByLabel('Valor recebido').inputValue()).toBe('5o');
      await page.keyboard.type('50');
      await press(page, 'F6');
      await expect.poll(() => payment(page).innerText()).toMatch(/Troco\s+R\$\s45,50/);
    } finally {
      await page.close();
    }
  });

  it('"não, é Pix": a outra tecla troca a forma, e corrigir uma acerta a outra', async () => {
    const { ctx, page } = await openStore();
    const chosen = page.locator('.sale-methods button.primary');
    const shown = async (texts: string[]) => {
      await expect
        .poll(async () =>
          (await chosen.allInnerTexts()).map((text) => text.replaceAll(/\s+/g, ' ')),
        )
        .toEqual(texts);
    };
    try {
      await typeInSale(page, `2*${BEER.code}`); // R$ 12,00
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await page.waitForTimeout(400);
      // As duas teclas no mesmo toque: vale a primeira.
      await press(page, 'F8', 'F7');
      await shown(['Débito 12,00 F8']);
      await payment(page).getByText('Mudou? Tecle a outra forma.').waitFor();
      await page.waitForTimeout(400);
      await press(page, 'F7');
      await shown(['Pix 12,00 F7']);
      // Uma parte em dinheiro; e o Pix era de 8.
      await page.keyboard.type('5');
      await press(page, 'F6');
      await shown(['Dinheiro 5,00 F6', 'Pix 7,00 F7']);
      await page.keyboard.type('8');
      await press(page, 'F7');
      await shown(['Dinheiro 4,00 F6', 'Pix 8,00 F7']);
      // Com duas formas, a terceira não troca nada: o primeiro Enter só avisa.
      await page.waitForTimeout(400);
      await press(page, 'F8');
      await payment(page).getByText('Já está tudo pago').waitFor();
      await press(page, 'Enter');
      await payment(page).getByText('Está certo? Tecle Enter de novo.').waitFor();
      expect(recordedSales(ctx)).toBe(0);
      await press(page, 'Enter');
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      expect(
        ctx.database.current
          .prepare('SELECT method, amount_cents AS paid FROM sale_payments ORDER BY method')
          .all(),
      ).toMatchObject([
        { method: 'cash', paid: 400 },
        { method: 'pix', paid: 800 },
      ]);
    } finally {
      await page.close();
    }
  });

  it('F6 a F9 sem o F4 abrem o pagamento, com o valor digitado', async () => {
    const { page } = await openStore();
    try {
      await typeInSale(page, `2*${BEER.code}`);
      await page.keyboard.type('20');
      await press(page, 'F6');
      await expect.poll(() => payment(page).innerText()).toMatch(/Troco\s+R\$\s8,00/);
      await press(page, 'Enter');
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
    } finally {
      await page.close();
    }
  });
});

describe('o que muda no meio da venda', () => {
  it('fardo consertado no cadastro, com menos na loja do que ele leva; de volta, a última fica marcada', async () => {
    const { ctx, page, productIds } = await openStore([BREAD, { ...BEER, units: 6 }]);
    try {
      await typeInSale(page, BREAD.code);
      await typeInSale(page, BEER.code);
      await cartRows(page).nth(1).waitFor();
      // Vai a Produtos, e o código da lata era o do fardo.
      await openArea(page, 'Produtos');
      await page.getByRole('heading', { name: 'Produtos' }).waitFor();
      const db = ctx.database.current;
      const beer = getProduct(db, productIds[1] ?? 0);
      if (beer === null) throw new Error('sem produto');
      ctx.clock.time = new Date(ctx.clock.time.getTime() + 60_000);
      updateProduct(
        db,
        beer.id,
        {
          ...beer,
          codes: [{ code: BEER.code, factorMilli: 12_000, label: null, ownPriceCents: 4800 }],
        },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
      await openArea(page, 'Vender');
      const row = cartRows(page).nth(1);
      await row.getByText('Cerveja Pilsen 350ml (Fardo com 12)').waitFor();
      await row.getByText('48,00').first().waitFor();
      await row.getByText('Só há 6').waitFor();
      await page
        .getByText('O preço mudou: Cerveja Pilsen 350ml (Fardo com 12) agora custa')
        .waitFor();
      expect(await row.getAttribute('class')).toBe('selected');
      await press(page, 'Delete');
      await expect.poll(() => cartRows(page).allInnerTexts()).toHaveLength(1);
      expect(await cartRows(page).innerText()).toContain('Pão de Queijo');
    } finally {
      await page.close();
    }
  });

  it('produto fora de linha fica marcado até sair da venda', async () => {
    const { ctx, page, productIds } = await openStore();
    try {
      for (const { code } of [BEER, ICE]) await typeInSale(page, code);
      await expect.poll(() => cartRows(page).count()).toBe(2);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await press(page, 'F6');
      ctx.database.current
        .prepare('UPDATE products SET active = 0 WHERE id = ?')
        .run(productIds[0] ?? 0);
      await press(page, 'Enter');

      const why = page.getByText(
        'Cerveja Pilsen 350ml está fora de linha. Tire o produto (Del) para continuar.',
      );
      await why.waitFor();
      expect(await cartRows(page).nth(0).innerText()).toContain('Fora de linha');
      expect(await cartRows(page).nth(0).getAttribute('class')).toContain('selected');
      // F4 não abre o pagamento de novo; o Del tira o produto certo, mesmo com outro passado
      // depois.
      await press(page, 'F4');
      await page.waitForTimeout(400);
      expect(await payment(page).count()).toBe(0);
      await typeInSale(page, BREAD.code);
      await expect.poll(() => cartRows(page).count()).toBe(3);
      await press(page, 'Delete');
      await expect.poll(() => cartRows(page).count()).toBe(2);
      expect((await cartRows(page).allInnerTexts()).join()).not.toContain('Cerveja');
      expect(await why.count()).toBe(0);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await press(page, 'F6', 'Enter');
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      expect(recordedSales(ctx)).toBe(1);
    } finally {
      await page.close();
    }
  });

  it('código que passou para outro produto: passar de novo já põe o certo', async () => {
    const { ctx, page, productIds } = await openStore();
    try {
      await typeInSale(page, BEER.code);
      await expect.poll(() => cartRows(page).count()).toBe(1);
      // Em outro aparelho, o código sai da cerveja e vai para o gelo.
      const db = ctx.database.current;
      const later = new Date(ctx.clock.time.getTime() + 60_000);
      ctx.clock.time = later;
      db.prepare('UPDATE product_codes SET product_id = ? WHERE code = ?').run(
        productIds[1] ?? 0,
        BEER.code,
      );
      db.prepare('UPDATE products SET updated_at = ?').run(later.toISOString());
      await typeInSale(page, BREAD.code);
      const why = page.getByText(/não é mais de Cerveja Pilsen 350ml\. Tire o produto/);
      await why.waitFor();
      expect(await why.innerText()).not.toContain('Linha');
      await press(page, 'Delete');
      await expect.poll(() => cartRows(page).count()).toBe(1);
      await readBarcode(page, BEER.code);
      await expect.poll(() => cartRows(page).nth(1).innerText()).toContain('Gelo em Cubo 5kg');
    } finally {
      await page.close();
    }
  });

  it('caixa aberto em outro aparelho: o F4 já vale', async () => {
    const { ctx, page } = await openSalePage(edge, [BEER], { cashOpen: false });
    try {
      await typeInSale(page, BEER.code);
      await press(page, 'F4');
      await page.getByText('Abra o caixa para vender.').waitFor();
      openCash(ctx.database.current, { openingFloatCents: 5000 }, SYSTEM_ACTOR, ctx.clock.time);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor({ timeout: 5000 });
      expect(await page.getByText('O caixa está fechado').count()).toBe(0);
    } finally {
      await page.close();
    }
  });
});

describe('preço e combo que mudam no meio da venda', () => {
  it('o preço novo fica escrito até o fim, e o total que muda no pagamento avisa', async () => {
    const { ctx, page, productIds } = await openStore();
    try {
      await page.clock.install();
      await page.reload();
      await typeInSale(page, `2*${BEER.code}`);
      ctx.database.current
        .prepare('UPDATE products SET price_cents = 700, updated_at = ? WHERE id = ?')
        .run(ctx.clock.time.toISOString(), productIds[0] ?? 0);
      await typeInSale(page, BEER.code);
      const news = page.getByText(/O preço mudou: Cerveja Pilsen 350ml agora custa R\$\s7,00\./);
      await news.waitFor();
      // Outro produto não apaga o aviso.
      await typeInSale(page, ICE.code);
      await expect.poll(() => cartRows(page).count()).toBe(2);
      expect(await news.count()).toBe(1);

      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await page.keyboard.type('50');
      await press(page, 'F6');
      // Um combo novo, cadastrado em outro aparelho, chega na carga do minuto.
      createCombo(
        ctx.database.current,
        {
          name: 'Três cervejas',
          priceCents: 1800,
          groups: [{ qtyMilli: 3000, productIds: [productIds[0] ?? 0] }],
        },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
      await page.clock.fastForward(61_000);
      await payment(page)
        .getByText(/O total mudou: agora é R\$\s33,00\./)
        .waitFor();
      expect(await payment(page).innerText()).toMatch(/Troco\s+R\$\s17,00/);
    } finally {
      await page.close();
    }
  });
});

describe('o que a tela diz com a venda aberta', () => {
  it('nome e preço mudados juntos: o preço novo também é avisado', async () => {
    const { ctx, page, productIds } = await openStore();
    try {
      await typeInSale(page, BEER.code);
      await expect.poll(() => cartRows(page).count()).toBe(1);
      ctx.database.current
        .prepare('UPDATE products SET name = ?, search_name = ?, price_cents = 700 WHERE id = ?')
        .run('Pilsen Lata', 'pilsen lata', productIds[0] ?? 0);
      await typeInSale(page, ICE.code);
      // Com o nome que está na linha: o de agora, assim que os produtos chegam de novo.
      await page.getByText(/O preço mudou: Pilsen Lata agora custa R\$\s7,00\./).waitFor();
      await cartRows(page).nth(0).getByText('Pilsen Lata').waitFor();
      await expect.poll(() => total(page).innerText()).toContain('22,00');
    } finally {
      await page.close();
    }
  });

  it('o fardo conta 1, como no Caixa e em Procurar venda', async () => {
    const beer = { ...BEER, pack: '17890194101016' };
    const { page } = await openStore([beer]);
    try {
      await typeInSale(page, beer.pack);
      await typeInSale(page, `3*${beer.code}`);
      await expect.poll(() => cartRows(page).count()).toBe(2);
      await expect.poll(() => total(page).innerText()).toContain('4 itens');
    } finally {
      await page.close();
    }
  });

  it('a hora de "Últimas vendas" não quebra em duas linhas', async () => {
    const boat = { name: 'Lancha', code: 'LANCHA', priceCents: 1_000_000, units: 0 };
    const { ctx, page } = await openStore([boat]);
    try {
      // R$ 10.000,00 em duas formas, devolvida: a linha mais larga.
      await typeInSale(page, boat.code);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await page.keyboard.type('5000');
      await press(page, 'F7', 'F9', 'Enter');
      await page.getByRole('heading', { name: 'Venda nº 1 concluída' }).waitFor();
      returnItems(
        ctx.database.current,
        1,
        {
          clientId: 'devolver-lancha-0001',
          reason: 'customer_gave_up',
          note: null,
          restock: true,
          lines: [{ lineNo: 1, qtyMilli: 1000 }],
          refunds: [{ method: 'pix', amountCents: 1_000_000 }],
        },
        SYSTEM_ACTOR,
        ctx.clock.time,
      );
      await page.reload();
      await page.getByText('Devolvido 10.000,00').waitFor();
      const time = page.getByRole('region', { name: 'Últimas vendas' }).getByRole('link').first();
      expect((await time.boundingBox())?.height ?? 99).toBeLessThan(30);
    } finally {
      await page.close();
    }
  });

  it('caixa fechado em outro aparelho: a faixa de cima diz o mesmo que a tela', async () => {
    const { ctx, page } = await openSalePage(edge, [BEER], { cashOpen: false });
    try {
      // O caixa de sexta ficou aberto; hoje é domingo.
      const friday = new Date(ctx.clock.time.getTime() - 48 * 3_600_000);
      openCash(ctx.database.current, { openingFloatCents: 10_000 }, SYSTEM_ACTOR, friday);
      await page.reload();
      const banner = page.getByText('O caixa de sexta, 18/12 ainda está aberto.');
      await banner.waitFor();
      await typeInSale(page, BEER.code);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      await press(page, 'F6');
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
      await press(page, 'Enter');
      await page.getByText('A venda não foi gravada: o caixa está fechado.').waitFor();
      await expect.poll(() => banner.count(), { timeout: 3000 }).toBe(0);
    } finally {
      await page.close();
    }
  });

  it('a tecla de função errada não leva o cursor para fora da tela', async () => {
    const { page } = await openStore();
    const keys = ['F1', 'F2', 'F3', 'F4', 'F6', 'F7', 'F8', 'F9', 'F10'];
    /** As teclas que a tela deixou para o Edge (o F4 leva à barra de endereço). */
    const loose = async (skip: readonly string[] = []): Promise<unknown> => {
      await page.evaluate('window.soltas = []');
      await press(page, ...keys.filter((key) => !skip.includes(key)));
      return await page.evaluate('window.soltas');
    };
    try {
      await page.evaluate(
        "window.addEventListener('keydown', (e) => { if (!e.defaultPrevented) window.soltas.push(e.key); })",
      );
      await typeInSale(page, BEER.code);
      await expect.poll(() => cartRows(page).count()).toBe(1);
      expect(await loose(['F2', 'F4', 'F6', 'F7', 'F8', 'F9'])).toEqual([]);
      await press(page, 'F4');
      await page.getByLabel('Valor recebido').waitFor();
      expect(await loose(['F2'])).toEqual([]);
      await press(page, 'Escape', 'Escape');
      await askClear(page).waitFor();
      expect(await loose(['F2'])).toEqual([]);
      await press(page, 'Escape', 'F2');
      await page.getByRole('dialog', { name: 'Buscar produto' }).waitFor();
      expect(await loose(['F2'])).toEqual([]);
    } finally {
      await page.close();
    }
  });
});

describe('muitos produtos', () => {
  const many: SaleProduct[] = Array.from({ length: 60 }, (_, index) => ({
    name: `Cigarro Marca ${String(index + 1).padStart(2, '0')}`,
    code: `CIG${String(index + 1).padStart(3, '0')}`,
    priceCents: 1000,
    units: 0,
  }));

  it('o produto lido e o escolhido ficam à vista, com o campo e os botões', async () => {
    const { page } = await openStore(many);
    try {
      for (const { code } of many.slice(0, 14)) await typeInSale(page, code);
      await expect.poll(() => cartRows(page).count()).toBe(14);
      const selected = page.locator('.sale-cart tr.selected');
      const seen = async (): Promise<boolean[]> => [
        await onScreen(page, selected),
        await onScreen(page, field(page)),
        await onScreen(page, page.getByRole('button', { name: 'Limpar tudo' })),
      ];
      expect(await selected.innerText()).toContain('Marca 14');
      expect(await seen()).toEqual([true, true, true]);
      for (let step = 0; step < 13; step += 1) await press(page, 'ArrowUp');
      expect(await selected.innerText()).toContain('Marca 01');
      expect(await seen()).toEqual([true, true, true]);
      // A linha de cima não fica escondida atrás do cabeçalho da lista.
      const head = await page.locator('.sale-cart thead').boundingBox();
      const row = await selected.boundingBox();
      expect((row?.y ?? 0) + 1).toBeGreaterThanOrEqual((head?.y ?? 0) + (head?.height ?? 0));
    } finally {
      await page.close();
    }
  });

  it('na busca, a escolhida fica à vista e a tela diz que há mais', async () => {
    const { page } = await openStore(many);
    try {
      await press(page, 'F2');
      await page.keyboard.type('cigarro');
      await page.getByText('Há 60 com esse nome').waitFor();
      for (let step = 0; step < 20; step += 1) await press(page, 'ArrowDown');
      const option = page.locator('[role=option][aria-selected=true]');
      expect(await option.innerText()).toContain('Marca 21');
      const list = await page.getByRole('listbox').boundingBox();
      const chosen = await option.boundingBox();
      expect(chosen?.y ?? 0).toBeGreaterThanOrEqual((list?.y ?? 0) - 1);
      expect((chosen?.y ?? 0) + (chosen?.height ?? 0)).toBeLessThanOrEqual(
        (list?.y ?? 0) + (list?.height ?? 0) + 1,
      );
      // O botão direito do mouse não escolhe.
      await option.click({ button: 'right' });
      expect(await page.getByRole('dialog', { name: 'Buscar produto' }).count()).toBe(1);
    } finally {
      await page.close();
    }
  });
});

describe('textos e valores que cabem na tela', () => {
  it('total enorme, código comprido e o dia no meio da frase', async () => {
    const boat = { name: 'Lancha', code: 'LANCHA', priceCents: 10_000_000, units: 0 };
    const { ctx, page, address } = await openStore([boat]);
    try {
      const fits = 'document.documentElement.scrollWidth <= document.documentElement.clientWidth';
      await typeInSale(page, `9*${boat.code}`);
      await expect.poll(() => total(page).innerText()).toContain('900.000,00');
      const inside =
        "(() => { const box = document.querySelector('.sale .tag'); return box.scrollWidth <= box.clientWidth; })()";
      expect(await page.evaluate(inside)).toBe(true);
      expect(await page.evaluate(fits)).toBe(true);
      await typeInSale(page, '1'.repeat(150));
      await page.getByRole('alert').first().waitFor();
      expect(await page.evaluate(fits)).toBe(true);

      // No dia seguinte (a sessão já acabou).
      ctx.clock.time = new Date(ctx.clock.time.getTime() + 24 * 3_600_000);
      await enterWithPin(page, address, 'Loja', PIN);
      await page.getByText('O caixa de domingo, 20/12 ainda está aberto.').waitFor();
    } finally {
      await page.close();
    }
  });
});
