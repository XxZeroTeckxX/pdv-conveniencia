// Testes de ponta a ponta no Edge do Windows: gera a interface uma vez por arquivo,
// abre o navegador e entra com o PIN. Sem baixar navegador.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll } from 'vitest';

const WEB_ROOT = join(import.meta.dirname, '..', '..', '..', 'web');
/** Espera máxima por um elemento; menor só para provar que o teste falha no código antigo. */
const WAIT_MS = Number(process.env.PDV_TESTE_ESPERA_MS ?? 30_000);

export interface Viewport {
  width: number;
  height: number;
}

export interface Edge {
  /** Pasta da interface gerada (só depois do beforeAll). */
  webDir: () => string;
  newPage: (viewport?: Viewport) => Promise<Page>;
}

/** Prepara a interface e o Edge para o arquivo de teste inteiro. */
export function useEdge(): Edge {
  let webDir = '';
  let browser: Browser | null = null;

  beforeAll(async () => {
    // Uma pasta para todos os testes do arquivo: o makeTempDir a apagaria no fim do primeiro.
    webDir = mkdtempSync(join(tmpdir(), 'pdv-test-web-'));
    await build({
      root: WEB_ROOT,
      configFile: join(WEB_ROOT, 'vite.config.ts'),
      logLevel: 'error',
      build: { outDir: webDir, emptyOutDir: true },
    });
    try {
      // Sem o --hide-scrollbars que o playwright põe no modo headless: a barra vertical de
      // verdade come a largura da página, como no PC do caixa.
      browser = await chromium.launch({
        channel: 'msedge',
        headless: true,
        ignoreDefaultArgs: ['--hide-scrollbars'],
      });
    } catch (error) {
      throw new Error(`Não consegui abrir o Edge do Windows: ${String(error)}`, {
        cause: error,
      });
    }
  }, 120_000);

  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      if (webDir !== '') rmSync(webDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  return {
    webDir: () => webDir,
    newPage: async (viewport = { width: 1280, height: 800 }) => {
      if (browser === null) throw new Error('Edge não abriu');
      const context = await browser.newContext({ viewport });
      context.setDefaultTimeout(WAIT_MS);
      const page = await context.newPage();
      page.once('close', () => void context.close().catch(() => undefined));
      return page;
    },
  };
}

/** Outra aba do mesmo navegador: a mesma sessão e o mesmo armazenamento. */
export async function newTab(page: Page, address: string): Promise<Page> {
  const tab = await page.context().newPage();
  await tab.goto(address);
  return tab;
}

/** Abre o sistema e entra com o PIN. Com mais de um usuário, escolhe a pessoa antes. */
export async function enterWithPin(
  page: Page,
  address: string,
  user: string,
  pin: string,
  choose = false,
): Promise<void> {
  await page.goto(address);
  // (O botão da pessoa tem role=listitem; acha-se pelo texto.)
  if (choose) await page.getByText(user, { exact: true }).click();
  await page.getByLabel(`PIN de ${user}`, { exact: true }).waitFor();
  await page.keyboard.type(pin);
  await page.getByRole('navigation', { name: 'Menu' }).waitFor();
}

/** Vai para uma área pelo menu lateral. */
export async function openArea(page: Page, label: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Menu' })
    .getByRole('link', { name: label, exact: true })
    .click();
}

/**
 * Lê um código como o leitor. O ritmo é o que diz que foi o leitor, e por isso cada
 * tecla leva a hora dela: com o PC ocupado, as teclas do `keyboard.type` se espaçam, e a
 * leitura passava por digitação.
 */
export async function readBarcode(
  page: Page,
  code: string,
  /** Uma pausa do leitor (sem fio, ou computador ocupado), depois de `after` teclas. */
  pause = { after: 0, ms: 0 },
): Promise<void> {
  const session = await page.context().newCDPSession(page);
  let timestamp = Date.now() / 1000;
  for (const [index, key] of [...Array.from(code), 'Enter'].entries()) {
    if (index > 0 && index === pause.after) {
      await page.waitForTimeout(pause.ms);
      timestamp += pause.ms / 1000;
    }
    const text = key === 'Enter' ? '\r' : key;
    const windowsVirtualKeyCode = key === 'Enter' ? 13 : key.toUpperCase().charCodeAt(0);
    const event = { key, windowsVirtualKeyCode };
    timestamp += 0.004;
    await session.send('Input.dispatchKeyEvent', { type: 'keyDown', text, timestamp, ...event });
    timestamp += 0.004;
    await session.send('Input.dispatchKeyEvent', { type: 'keyUp', timestamp, ...event });
  }
  await session.detach();
}

/** Clique duplo de gente: o 2º vem `gapMs` depois do 1º, no mesmo ponto da tela. */
export async function doubleClick(page: Page, target: Locator, gapMs = 120): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (box === null) throw new Error('O alvo do clique duplo não está na tela');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  await page.waitForTimeout(gapMs);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
}
