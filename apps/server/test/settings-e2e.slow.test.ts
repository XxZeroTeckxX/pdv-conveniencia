// Ajustes no Edge do Windows, como no dia a dia: dois computadores salvando, números
// digitados errado, a roda do mouse, sair sem salvar, o dia fechado, a taxa vazia; e o Backup:
// restaurar da lista, do arquivo certo e do errado.
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { readSettings } from '../src/settings/settings.ts';
import { listUsers, updateUser } from '../src/users/users.ts';
import { addUser, loginAs, startAuthApp, withSession, type AuthApp } from './helpers/auth-app.ts';
import { enterWithPin, openArea, useEdge } from './helpers/edge.ts';

const PIN = '2580';

const edge = useEdge();

interface Store {
  ctx: AuthApp;
  address: string;
  /** Um computador; `other` abre outro, com a própria sessão. */
  page: Page;
  other: () => Promise<Page>;
}

async function withSettings(area: string, run: (store: Store) => Promise<void>): Promise<void> {
  const ctx = await startAuthApp({ extra: { webDir: edge.webDir() }, withBackups: true });
  await addUser(ctx, 'Loja', 'admin', PIN);
  const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const pages: Page[] = [];
  const other = async (): Promise<Page> => {
    const page = await edge.newPage({ width: 1024, height: 768 });
    pages.push(page);
    await enterWithPin(page, address, 'Loja', PIN);
    await openArea(page, 'Ajustes');
    if (area !== 'Loja') await page.getByRole('link', { name: area, exact: true }).click();
    return page;
  };
  try {
    await run({ ctx, address, page: await other(), other });
  } finally {
    for (const page of pages) await page.close();
  }
}

const save = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
};
const fees = (ctx: AuthApp) => readSettings(ctx.database.current).paymentFeesBps;
const store = (ctx: AuthApp) => readSettings(ctx.database.current);

describe('dois computadores nos Ajustes', () => {
  it('taxas diferentes: ficam as duas, e o segundo vê a do primeiro', async () => {
    await withSettings('Taxas do cartão', async ({ ctx, page, other }) => {
      const second = await other();
      await second.getByLabel('Débito').waitFor();
      await page.getByLabel('Crédito').fill('4,99');
      await save(page);
      await page.getByText('Salvo.').waitFor();
      await second.getByLabel('Débito').fill('2,5');
      await save(second);
      await second.getByText('Salvo. Com esta tela aberta, também mudou: Crédito').waitFor();
      expect(fees(ctx)).toEqual({ cash: 0, pix: 0, debit: 250, credit: 499 });
      expect(await second.getByLabel('Crédito').inputValue()).toBe('4,99');
      expect(await second.getByLabel('Débito').inputValue()).toBe('2,50');
    });
  });

  it('a mesma taxa: avisa qual está gravada, e salvar de novo vale', async () => {
    await withSettings('Taxas do cartão', async ({ ctx, page, other }) => {
      const second = await other();
      await second.getByLabel('Crédito').waitFor();
      await page.getByLabel('Crédito').fill('4,99');
      await save(page);
      await page.getByText('Salvo.').waitFor();
      await second.getByLabel('Crédito').fill('3,99');
      await save(second);
      const clash = second.getByRole('alert').filter({ hasText: 'Crédito (agora 4,99%)' });
      await clash.waitFor();
      expect(fees(ctx).credit).toBe(499);
      expect(await second.getByLabel('Crédito').inputValue()).toBe('3,99');
      await save(second);
      await second.getByText('Salvo.').waitFor();
      expect(fees(ctx).credit).toBe(399);
    });
  });
});

describe('usuário mudado nos dois computadores', () => {
  it('mudar o acesso não desfaz o nome trocado no outro', async () => {
    await withSettings('Usuários', async ({ ctx, page }) => {
      const maria = await addUser(ctx, 'Maria', 'owner', '1234');
      await page.reload();
      await page.getByRole('button', { name: 'Mudar Maria' }).click();
      const db = ctx.database.current;
      updateUser(db, maria, { name: 'Maria Clara' }, SYSTEM_ACTOR, ctx.clock.time);
      await page.getByLabel('Acesso').selectOption('admin');
      await save(page);
      await page.getByText('Salvo.').waitFor();
      const saved = listUsers(db).find((user) => user.id === maria);
      expect(saved).toMatchObject({ name: 'Maria Clara', role: 'admin' });
      await page.getByRole('button', { name: 'Mudar Maria Clara' }).waitFor();
    });
  });
});

describe('o que falta salvar', () => {
  it('"Salvo." sai ao mexer de novo, e trocar de tela pergunta antes', async () => {
    await withSettings('Loja', async ({ ctx, page }) => {
      const days = page.getByLabel(/^Avisar/);
      await days.fill('15');
      await save(page);
      const saved = page.getByText('Salvo.');
      await saved.waitFor();
      await days.fill('20');
      expect(await saved.count()).toBe(0);
      await page.getByRole('link', { name: 'Taxas do cartão' }).click();
      await page.getByRole('dialog', { name: 'Sair sem salvar?' }).waitFor();
      await page.keyboard.press('Escape');
      expect(await days.inputValue()).toBe('20');
      expect(store(ctx).expiryAlertDays).toBe(15);
      // Voltar ao que estava não é mais mudança.
      await days.fill('15');
      await page.getByRole('link', { name: 'Taxas do cartão' }).click();
      await page.getByRole('heading', { name: 'Taxas do cartão (%)' }).waitFor();
    });
  });
});

describe('horário da loja', () => {
  it('a mesma hora para abrir e fechar diz o dia; fechar o dia não esconde o erro', async () => {
    await withSettings('Loja', async ({ ctx, page }) => {
      await page.getByLabel('Segunda: fecha às').fill('18:00');
      await save(page);
      await page.getByText('Segunda: abre e fecha no mesmo horário.').waitFor();
      await page.getByRole('checkbox', { name: 'Segunda' }).uncheck();
      await save(page);
      await page.getByText('Salvo.').waitFor();
      expect(store(ctx).storeHours[1]).toEqual({
        open: false,
        opensAt: '18:00',
        closesAt: '00:00',
      });
    });
  });
});

describe('números dos ajustes', () => {
  it('apagar e digitar dá o que se digitou; o que não é número é recusado dizendo qual', async () => {
    await withSettings('Loja', async ({ ctx, page }) => {
      const days = page.getByLabel(/^Avisar/);
      await days.click();
      await page.keyboard.press('Backspace');
      expect(await days.inputValue()).toBe('');
      await page.keyboard.type('15', { delay: 70 });
      expect(await days.inputValue()).toBe('15');
      for (const wrong of ['7.5', '-3', 'sete', '', '999']) {
        await days.fill(wrong);
        await save(page);
        await page
          .getByText('Avisar antes de um produto vencer: escreva um número de 0 a 365.')
          .waitFor();
        expect(await days.inputValue()).toBe(wrong);
      }
      expect(store(ctx).expiryAlertDays).toBe(7);
    });
  });

  it('a roda do mouse em cima do campo rola a página, e o número fica', async () => {
    await withSettings('Loja', async ({ page }) => {
      const minutes = page.getByLabel(/^Lembrar de fechar o caixa/);
      await minutes.fill('90');
      await minutes.click();
      const box = await minutes.boundingBox();
      await page.mouse.move((box?.x ?? 0) + 10, (box?.y ?? 0) + 10);
      for (let i = 0; i < 3; i += 1) await page.mouse.wheel(0, 100);
      await page.waitForTimeout(300);
      expect(await minutes.inputValue()).toBe('90');
    });
  });
});

describe('taxas', () => {
  it('a vazia diz de qual é; "3," e ",5" valem; depois de salvar, aparece por extenso', async () => {
    await withSettings('Taxas do cartão', async ({ ctx, page }) => {
      await page.getByLabel('Crédito').fill('');
      await save(page);
      await page.getByText('Crédito: escreva a taxa em %, de 0 a 100 (ex.: 1,5).').waitFor();
      await page.getByLabel('Crédito').fill('3,');
      await page.getByLabel('Pix').fill(',5');
      await save(page);
      await page.getByText('Salvo.').waitFor();
      expect(fees(ctx)).toEqual({ cash: 0, pix: 50, debit: 0, credit: 300 });
      expect(await page.getByLabel('Crédito').inputValue()).toBe('3,00');
      expect(await page.getByLabel('Pix').inputValue()).toBe('0,50');
    });
  });
});

describe('Backup', () => {
  /** Uma cópia, com o arquivo de baixar para o Drive. */
  async function exported(ctx: AuthApp): Promise<Buffer> {
    const admin = await loginAs(ctx, 1, PIN);
    const url = '/api/backups/export';
    return (await ctx.app.inject({ method: 'GET', url, ...withSession(admin) })).rawPayload;
  }

  async function confirmRestore(page: Page): Promise<void> {
    await page.getByLabel(/^Para confirmar/).fill('restaurar');
    await page.getByRole('button', { name: 'Restaurar', exact: true }).last().click();
  }

  it('restaurar da lista: a tela do PIN diz para quando voltou e onde está o de antes', async () => {
    await withSettings('Backup', async ({ page }) => {
      await page.getByRole('button', { name: 'Copiar agora' }).click();
      await page.getByText('Cópia feita.').waitFor();
      await page.getByRole('button', { name: 'Restaurar', exact: true }).click();
      await confirmRestore(page);
      await page.getByText(/Pronto: o sistema voltou para a cópia de 20\/12.*, 18:00\./).waitFor();
      await page.getByText('Ajustes › Backup: "Antes de restaurar".').waitFor();
      await page.locator('.pinpad').waitFor();
      await page.keyboard.type(PIN);
      await page.getByRole('navigation', { name: 'Menu' }).waitFor();
      expect(await page.getByText('Pronto: o sistema voltou').count()).toBe(0);
    });
  });

  it('arquivo certo restaura; o errado é recusado ao escolher, sem enviar nada', async () => {
    await withSettings('Backup', async ({ ctx, page }) => {
      const buffer = await exported(ctx);
      const sent: string[] = [];
      page.on('request', (request) => {
        if (request.url().includes('restore-file')) sent.push(request.url());
      });
      const choose = (name: string, bytes: Buffer) =>
        page
          .locator('input[type=file]')
          .setInputFiles({ name, mimeType: 'application/zip', buffer: bytes });
      for (const wrong of [Buffer.from('PK\u0003\u0004 fotos do celular'), Buffer.alloc(0)]) {
        await choose('fotos.zip', wrong);
        await page.getByText('Este arquivo não é uma cópia do PDV.').waitFor();
        expect(await page.getByRole('dialog').count()).toBe(0);
      }
      expect(sent).toEqual([]);

      await choose('pdv-exportacao.zip', buffer);
      await page.getByRole('dialog', { name: /pdv-exportacao\.zip/ }).waitFor();
      expect(await page.getByText('Este arquivo não é uma cópia do PDV.').count()).toBe(0);
      await confirmRestore(page);
      await page.getByText('Pronto: o sistema voltou para a cópia de').waitFor();
      expect(sent).toHaveLength(1);
    });
  });

  it('os horários das cópias: o repetido e o vazio dizem o que é, e o certo salva', async () => {
    await withSettings('Backup', async ({ ctx, page }) => {
      await page.getByLabel('Horário 1', { exact: true }).fill('15:00');
      await save(page);
      await page.getByText('Cópias automáticas: há horários repetidos.').waitFor();
      await page.getByLabel('Horário 1', { exact: true }).fill('');
      await save(page);
      await page.getByText('Cópias automáticas: preencha o horário (ex.: 18:00).').waitFor();
      await page.getByLabel('Horário 1', { exact: true }).fill('04:30');
      await page.getByLabel(/^Lembrar de salvar/).fill('0');
      await save(page);
      await page.getByText('Lembrar do Google Drive: escreva um número de 1 a 365.').waitFor();
      await page.getByLabel(/^Lembrar de salvar/).fill('5');
      await save(page);
      await page.getByText('Salvo.').waitFor();
      expect(store(ctx)).toMatchObject({ backupTimes: ['04:30', '15:00'], exportReminderDays: 5 });
    });
  });

  it('seis horários cabem no cartão, em 1024 px', async () => {
    await withSettings('Backup', async ({ page }) => {
      const more = page.getByRole('button', { name: 'Mais um horário' });
      for (let count = 2; count < 6; count += 1) await more.click();
      expect(await page.getByLabel(/^Horário \d/).count()).toBe(6);
      const over = await page.evaluate(
        "Math.max(...[...document.querySelectorAll('.time-item')].map((e) => " +
          "e.getBoundingClientRect().right - e.closest('.card').getBoundingClientRect().right))",
      );
      expect(Number(over)).toBeLessThan(0);
    });
  });

  it('baixar a cópia: diz onde o arquivo está e como levá-lo ao Drive', async () => {
    await withSettings('Backup', async ({ page }) => {
      await page.getByText('Baixe, copie para um pen drive').waitFor();
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Baixar cópia' }).click();
      const name = (await download).suggestedFilename();
      await page.getByText(`${name} baixado: está na pasta Downloads deste computador`).waitFor();
      // Aberto no caixa, "Neste computador" era mentira: as cópias ficam no servidor.
      await page.getByRole('heading', { name: 'Cópias no servidor' }).waitFor();
    });
  });

  it('sem nenhuma cópia baixada, não fala em baixar "outra"', async () => {
    await withSettings('Backup', async ({ page }) => {
      await page.getByText('Nenhuma cópia foi baixada ainda.').waitFor();
      expect(await page.getByText('baixar outra').count()).toBe(0);
    });
  });
});
