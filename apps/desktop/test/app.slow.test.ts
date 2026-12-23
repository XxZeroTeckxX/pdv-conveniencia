// App do caixa com o Electron de verdade (modo de teste: janela escondida). Confere as
// condições do usuário: tela de sem conexão e reconexão sozinha, nada do Node na página,
// janela externa e navegação para fora bloqueadas, DevTools desligado na versão empacotada.
// Roda o app do desenvolvimento e, se existir, o empacotado (release/caixa/win-unpacked).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  startServerProcess,
  type RunningServer,
} from '../../server/test/helpers/server-process.ts';

const DESKTOP = join(import.meta.dirname, '..');
const PACKAGED_EXE = join(
  DESKTOP,
  '..',
  '..',
  'release',
  'caixa',
  'win-unpacked',
  'PDV-Conveniencia.exe',
);
const electronPath = createRequire(import.meta.url)('electron') as string;
const dirs: string[] = [];

/** App compilado só para este arquivo de teste. */
let appDir = '';

beforeAll(() => {
  appDir = tempDir();
  const built = spawnSync(process.execPath, [join(DESKTOP, 'build.ts'), appDir], {
    encoding: 'utf8',
  });
  if (built.status !== 0) throw new Error(built.stderr);
});

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pdv-caixa-'));
  dirs.push(dir);
  return dir;
}

/** Abre o app sem servidor, sobe o servidor e devolve o relatório do modo de teste. */
async function runAgainstLateServer(
  command: string,
  args: string[],
): Promise<{
  port: number;
  value: (prefix: string) => string;
}> {
  const port = await freePort();
  const caixaConfig = join(tempDir(), 'servidor.json');
  writeFileSync(
    caixaConfig,
    JSON.stringify({ servidor: '127.0.0.1', ipReserva: null, porta: port }),
  );

  const app = spawn(command, args, {
    env: {
      ...process.env,
      PDV_TESTE_RAPIDO: '1',
      PDV_CAIXA_CONFIG: caixaConfig,
      PDV_CAIXA_DADOS: tempDir(),
    },
  });
  let output = '';
  app.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  const exited = new Promise<number | null>((resolve) => app.once('exit', resolve));
  const waitFor = async (text: string, timeoutMs = 30_000): Promise<void> => {
    const start = Date.now();
    while (!output.includes(text)) {
      if (Date.now() - start > timeoutMs) throw new Error(`Esperava "${text}". Saída:\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  let server: RunningServer | null = null;
  try {
    // 1. Servidor fora do ar: tela de sem conexão, tentando de novo.
    await waitFor('PDV_TESTE sem-servidor 2');
    // 2. O servidor sobe: o app acha sozinho e abre a interface.
    const serverConfig = join(tempDir(), 'config.json');
    writeFileSync(
      serverConfig,
      JSON.stringify({
        environment: 'test',
        host: '127.0.0.1',
        port,
        dataDir: './dados',
        allowSeed: false,
      }),
    );
    server = await startServerProcess(serverConfig);
    await waitFor('PDV_TESTE carregou');
    expect(await exited).toBe(0);
  } finally {
    if (app.exitCode === null) app.kill();
    await server?.stop();
  }

  const lines = output.split(/\r?\n/);
  const value = (prefix: string): string =>
    lines.find((line) => line.startsWith(`PDV_TESTE ${prefix} `))?.slice(prefix.length + 11) ?? '';
  return { port, value };
}

function expectIsolated(port: number, value: (prefix: string) => string): void {
  expect(JSON.parse(value('node-na-pagina'))).toEqual({
    require: 'undefined',
    process: 'undefined',
    module: 'undefined',
  });
  expect(JSON.parse(value('preferencias'))).toMatchObject({
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
  });
  expect(value('janela-externa')).toBe('null');
  expect(value('url-depois-de-tentar-sair')).toBe(`http://127.0.0.1:${String(port)}/`);
}

describe('app do caixa (Electron)', () => {
  it('desenvolvimento: sem servidor mostra "sem conexão", reconecta sozinho e isola a página', async () => {
    const { port, value } = await runAgainstLateServer(electronPath, [join(appDir, 'main.cjs')]);
    expectIsolated(port, value);
  }, 90_000);

  it.skipIf(!existsSync(PACKAGED_EXE))(
    'empacotado: o mesmo, e com DevTools desligado',
    async () => {
      const { port, value } = await runAgainstLateServer(PACKAGED_EXE, []);
      expectIsolated(port, value);
      expect(JSON.parse(value('preferencias'))).toMatchObject({ devTools: false });
    },
    90_000,
  );
});
