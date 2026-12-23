import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SERVER_MAIN = join(import.meta.dirname, '..', '..', 'src', 'main.ts');

/** Grava um config.json de teste na pasta e devolve o caminho. */
export function writeTestConfig(dir: string, overrides: Record<string, unknown> = {}): string {
  const file = join(dir, 'config.json');
  writeFileSync(
    file,
    JSON.stringify({
      environment: 'test',
      host: '127.0.0.1',
      port: 0,
      dataDir: './dados',
      allowSeed: false,
      ...overrides,
    }),
    'utf8',
  );
  return file;
}

export interface RunningServer {
  url: string;
  child: ChildProcessWithoutNullStreams;
  output: () => string;
  stop: () => Promise<void>;
}

/** Sobe o servidor como processo e espera ele começar a escutar. */
export async function startServerProcess(
  configFile: string,
  extraArgs: readonly string[] = [],
  main: string = SERVER_MAIN,
): Promise<RunningServer> {
  const child = spawn(process.execPath, [main, '--config', configFile, ...extraArgs], {
    windowsHide: true,
  });
  let output = '';
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`O servidor não subiu a tempo:\n${output}`));
    }, 15_000);
    const onData = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
      const match = /Server listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`O servidor saiu com código ${String(code)}:\n${output}`));
    });
  });
  return {
    url,
    child,
    output: () => output,
    stop: async () => {
      if (child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    },
  };
}

/** Espera uma condição ficar verdadeira (para efeitos que acontecem em segundo plano). */
export async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('Tempo esgotado esperando a condição');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
