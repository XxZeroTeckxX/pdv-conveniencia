// App do caixa (Electron): uma janela dedicada que abre a interface do servidor da loja.
// Sem barra de endereço e sem menu. Se o servidor não responde, mostra a tela "Sem conexão
// com o servidor" e tenta de novo sozinho.
//
// O próprio app se atualiza pelo servidor da loja: baixa o instalador novo em segundo
// plano e só instala ao ser aberto, quando acha o servidor e antes de mostrar a tela de vendas.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, Menu, session } from 'electron';
import {
  AppUpdater,
  INSTALL_PAGE_PATH,
  installCommand,
  REOPENED_FLAG,
  type PendingUpdate,
} from './app-updater.ts';
import { loadConnectionConfig } from './connection-config.ts';
import { runConnectionLoop } from './connection-loop.ts';
import { loginItemSettings } from './login-item.ts';
import { candidatesFor, httpProbe, locateServer } from './server-locator.ts';
import { UPDATE_PUBLIC_KEY } from './update-key.ts';
import { isAllowedUrl, normalizeOrigin, secureWebPreferences } from './window-security.ts';

const RETRY_MS = 3000;
/** De quanto em quanto tempo pergunta por um app novo, além de ao abrir e ao reconectar. */
const UPDATE_CHECK_MS = 60 * 60 * 1000;
const UPDATE_LOG_MAX_BYTES = 100 * 1024;
/** Modo de teste automatizado: janela escondida e relatório na saída padrão. */
const SMOKE = process.env.PDV_TESTE_RAPIDO === '1';

app.setName('PDV Conveniência');
// Testes usam uma pasta temporária, para não deixar cache do Electron no PC de quem testa.
if (SMOKE && process.env.PDV_CAIXA_DADOS) app.setPath('userData', process.env.PDV_CAIXA_DADOS);
const OFFLINE_PAGE = join(__dirname, 'offline', 'offline.html');
const OFFLINE_URL = pathToFileURL(OFFLINE_PAGE).href;
const UPDATING_PAGE = join(__dirname, 'offline', 'atualizando.html');
const configFile = (): string =>
  process.env.PDV_CAIXA_CONFIG ?? join(app.getPath('userData'), 'servidor.json');

let mainWindow: BrowserWindow | null = null;
let serverOrigin: string | null = null;
let connecting = false;
/** A tela da loja já abriu nesta execução: daqui em diante o app não fecha para atualizar. */
let openedStore = false;
let updater: AppUpdater | null = null;
let checkingUpdate = false;

function report(message: string): void {
  if (SMOKE) process.stdout.write(`PDV_TESTE ${message}\n`);
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Anota o que a atualização fez, para quem for dar suporte (atualizacao.log). */
function logUpdate(message: string): void {
  report(`atualizacao ${message}`);
  const file = join(app.getPath('userData'), 'atualizacao.log');
  const line = `${new Date().toISOString()} ${app.getVersion()} ${message}\n`;
  try {
    const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (size > UPDATE_LOG_MAX_BYTES) writeFileSync(file, line, 'utf8');
    else appendFileSync(file, line, 'utf8');
  } catch {
    // O registro é só ajuda: nunca atrapalha a venda.
  }
}

/**
 * Atualizador do app instalado. No desenvolvimento não há o que atualizar; no modo de teste,
 * só com a chave do próprio teste (nunca no app empacotado: lá vale só a nossa).
 */
function createUpdater(): AppUpdater | null {
  const testKey = SMOKE && !app.isPackaged ? process.env.PDV_CAIXA_CHAVE : undefined;
  if (testKey === undefined && (!app.isPackaged || SMOKE)) return null;
  return new AppUpdater({
    dir: join(app.getPath('userData'), 'atualizacao'),
    currentVersion: app.getVersion(),
    publicKey: testKey ?? UPDATE_PUBLIC_KEY,
    installDirs: [app.getPath('temp'), dirname(process.execPath)],
  });
}

/** Procura um app novo no servidor e o deixa baixado; qualquer erro fica para a próxima. */
async function checkForUpdate(): Promise<void> {
  if (updater === null || serverOrigin === null || checkingUpdate) return;
  checkingUpdate = true;
  try {
    const result = await updater.check(serverOrigin);
    if (result.status === 'ready') logUpdate(`pronta ${result.versao}`);
    if (result.status === 'refused') logUpdate(`recusada: ${result.reason}`);
  } catch (error) {
    logUpdate(`adiada: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    checkingUpdate = false;
  }
}

/** Passa a vez para o instalador; `true` se ele começou e o app deve fechar. */
async function startInstaller(
  update: PendingUpdate & { status: 'ready' },
  origin: string,
): Promise<boolean> {
  const installPage = `${origin}${INSTALL_PAGE_PATH}`;
  const command = installCommand(update.installer, process.execPath, installPage);
  if (command === null) return false;
  logUpdate(`instalando ${update.versao}`);
  if (SMOKE) return true;
  const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  return new Promise((resolve) => {
    const child = spawn(shell, [command], {
      // Fora da pasta do programa: o instalador precisa trocá-la inteira.
      cwd: app.getPath('temp'),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
    child.once('error', (error) => {
      logUpdate(`não instalou: ${error.message}`);
      resolve(false);
    });
  });
}

/** Ao abrir: instala o que já estiver baixado e conferido. `true` se o app vai fechar. */
async function installPending(window: BrowserWindow, origin: string): Promise<boolean> {
  if (updater === null) return false;
  try {
    const pending = await updater.takeReady(origin, process.argv.includes(REOPENED_FLAG));
    if (pending.status === 'skipped') logUpdate(pending.reason);
    if (pending.status !== 'ready') return false;
    await window.loadFile(UPDATING_PAGE);
    if (!SMOKE) await sleep(1500); // dá tempo de ler por que a janela vai fechar
    return await startInstaller(pending, origin);
  } catch (error) {
    logUpdate(`não instalou: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Tela de sem conexão da tentativa, com o que foi tentado e o problema (se houver). */
async function showOffline(
  window: BrowserWindow,
  attempt: number,
  tried: string,
  problem: string,
): Promise<void> {
  report(`sem-servidor ${String(attempt)}`);
  const query = new URLSearchParams({
    tentativa: String(attempt),
    tentou: tried,
    // Sem o arquivo, a tela diz que o endereço é o que veio com o app.
    config: existsSync(configFile()) ? configFile() : '',
    problema: problem,
  });
  await window.loadURL(`${OFFLINE_URL}?${query.toString()}`);
}

/** Procura o servidor até achar; enquanto isso, mostra a tela de sem conexão. */
async function connect(window: BrowserWindow): Promise<void> {
  if (connecting) return;
  connecting = true;
  try {
    await runConnectionLoop({
      isDestroyed: () => window.isDestroyed(),
      tryOnce: async (attempt) => {
        serverOrigin = null;
        const { config, problem } = loadConnectionConfig(configFile());
        const found = await locateServer(config, httpProbe());
        if (found !== null) {
          serverOrigin = normalizeOrigin(found.origin);
          if (!openedStore && (await installPending(window, serverOrigin))) {
            app.quit();
            return true;
          }
          openedStore = true;
          await window.loadURL(`${found.origin}/`);
          if (!SMOKE) void checkForUpdate();
          return true;
        }
        const tried = candidatesFor(config).map((candidate) => candidate.origin);
        await showOffline(window, attempt, tried.join(' e '), problem ?? '');
        return false;
      },
      showOffline: (attempt, problem) => showOffline(window, attempt, '', problem),
      sleep: () => sleep(RETRY_MS),
    });
  } finally {
    connecting = false;
  }
}

/** Relatório do modo de teste: segurança, navegação bloqueada e janelas bloqueadas. */
async function smokeReport(window: BrowserWindow): Promise<void> {
  report(`preferencias ${JSON.stringify(secureWebPreferences(app.isPackaged))}`);
  // De dentro da página: não pode haver nada do Node.
  const nodeInPage: unknown = await window.webContents.executeJavaScript(
    'JSON.stringify({ require: typeof require, process: typeof process, module: typeof module })',
  );
  report(`node-na-pagina ${String(nodeInPage)}`);
  const opened: unknown = await window.webContents.executeJavaScript(
    'String(window.open("https://example.com/"))',
  );
  report(`janela-externa ${String(opened)}`);
  await window.webContents.executeJavaScript('location.href = "https://example.com/"; 1');
  await sleep(500);
  report(`url-depois-de-tentar-sair ${window.webContents.getURL()}`);
  report(`navegador ${window.webContents.getUserAgent()}`);
  await checkForUpdate();
  report(`carregou ${serverOrigin ?? ''}`);
  app.quit();
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    title: 'PDV Conveniência',
    autoHideMenuBar: true,
    backgroundColor: '#f4f5f7',
    webPreferences: secureWebPreferences(app.isPackaged),
  });

  // Só o servidor da loja e a tela de sem conexão. Nada de sair para outro endereço.
  const guard = (event: Electron.Event, url: string): void => {
    if (!isAllowedUrl(url, serverOrigin, OFFLINE_URL)) event.preventDefault();
  };
  window.webContents.on('will-navigate', guard);
  window.webContents.on('will-redirect', guard);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // Página do servidor caiu ao carregar ou o processo da página morreu: procura de novo.
  window.webContents.on('did-fail-load', (_event, _code, _description, url, isMainFrame) => {
    if (isMainFrame && !url.startsWith(OFFLINE_URL)) void connect(window);
  });
  window.webContents.on('render-process-gone', () => {
    void connect(window);
  });
  window.webContents.on('did-finish-load', () => {
    if (SMOKE && serverOrigin !== null && window.webContents.getURL().startsWith(serverOrigin)) {
      void smokeReport(window);
    }
  });

  window.once('ready-to-show', () => {
    if (SMOKE) return;
    window.maximize();
    window.show();
  });
  return window;
}

if (!app.requestSingleInstanceLock()) {
  // Já está aberto: o outro processo traz a janela para a frente.
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow === null) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  // Nenhuma janela extra, nenhum <webview>, nenhuma permissão (câmera, microfone etc.).
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
  });

  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
      callback(false);
    });
    // Abre sozinho quando o Windows do caixa entra (só na versão instalada).
    // No modo de teste nunca: o teste não pode mexer na inicialização do Windows deste PC.
    // Nome fixo, que o desinstalador apaga.
    if (app.isPackaged && !SMOKE) app.setLoginItemSettings(loginItemSettings());
    // Ajustes › App do caixa mostra a versão instalada neste computador.
    app.userAgentFallback = `${app.userAgentFallback} PDVCaixa/${app.getVersion()}`;
    updater = createUpdater();
    mainWindow = createWindow();
    void connect(mainWindow);
    setInterval(() => void checkForUpdate(), UPDATE_CHECK_MS);
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
