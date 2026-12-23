// Serviço do Windows no modo terminal: a mesma lógica que roda como serviço,
// testável sem administrador. Confere as condições do usuário: o Node volta se morrer, a
// parada é limpa e nunca sobra Node órfão (Job Object).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SERVICE_EXE,
  SERVICE_HASHES,
  SERVICE_SOURCE,
  sha256File,
  sourceHash,
} from '../scripts/build-service.ts';

const SERVER_MAIN = join(import.meta.dirname, '..', 'apps', 'server', 'src', 'main.ts');
const dirs: string[] = [];
const hosts: ChildProcessWithoutNullStreams[] = [];

afterEach(() => {
  for (const host of hosts.splice(0)) if (host.exitCode === null) host.kill();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function waitFor<T>(
  check: () => T | null | undefined | false,
  timeoutMs = 30_000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error('Tempo esgotado esperando a condição');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

interface HostOptions {
  /** Pasta de trabalho já criada (para preparar logs antes). */
  dir?: string;
  node?: string;
  main?: string;
  extraArgs?: string[];
}

function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pdv-servico-'));
  dirs.push(dir);
  return dir;
}

/**
 * Servidor de mentira: escreve algumas linhas e fica no ar até a entrada fechar (o serviço
 * manda "stop" e fecha). Com `exitAfterMs`, sai sozinho com código 3.
 */
function fakeServer(dir: string, exitAfterMs?: number): string {
  const file = join(dir, 'servidor-falso.mjs');
  writeFileSync(
    file,
    exitAfterMs === undefined
      ? "console.log('servidor falso no ar'); console.log('linha 2'); console.log('linha 3');\n" +
          "process.stdin.on('end', () => process.exit(0)); process.stdin.resume();\n"
      : `setTimeout(() => process.exit(3), ${String(exitAfterMs)});\n`,
  );
  return file;
}

function startHost(options: HostOptions = {}) {
  const dir = options.dir ?? newDir();
  const config = join(dir, 'config.json');
  writeFileSync(
    config,
    JSON.stringify({
      environment: 'test',
      host: '127.0.0.1',
      port: 0,
      dataDir: './dados',
      allowSeed: false,
    }),
  );
  const logs = join(dir, 'logs');
  const args = [
    '--console',
    '--node',
    options.node ?? process.execPath,
    '--main',
    options.main ?? SERVER_MAIN,
    '--config',
    config,
    '--logs',
    logs,
    ...(options.extraArgs ?? []),
  ];
  const host = spawn(SERVICE_EXE, args, { windowsHide: true });
  hosts.push(host);
  const log = (): string => {
    const file = join(logs, 'servico.log');
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  };
  const all = (regex: RegExp): string[] =>
    [...log().matchAll(new RegExp(regex.source, 'g'))].map((match) => match[1] ?? '');
  return { host, log, all };
}

describe.skipIf(process.platform !== 'win32')('serviço do Windows (modo terminal)', () => {
  it('o executável e o fonte são os registrados em hashes.json', () => {
    const hashes = JSON.parse(readFileSync(SERVICE_HASHES, 'utf8')) as {
      sourceSha256: string;
      exeSha256: string;
    };
    expect(sourceHash(SERVICE_SOURCE), 'fonte mudou: recompile (scripts/build-service.ts)').toBe(
      hashes.sourceSha256,
    );
    expect(sha256File(SERVICE_EXE)).toBe(hashes.exeSha256);
  });

  it('reinicia o Node que morreu à força e, ao parar, encerra limpo sem deixar órfão', async () => {
    const { host, log, all } = startHost();
    const listening = /Server listening at (http:\/\/127\.0\.0\.1:\d+)/;
    const started = /Servidor iniciado \(processo (\d+)\)/;

    const firstUrl = await waitFor(() => all(listening)[0]);
    const firstPid = Number(all(started)[0]);
    expect((await fetch(`${firstUrl}/api/health`)).status).toBe(200);

    process.kill(firstPid); // morte à força (TerminateProcess)

    const secondUrl = await waitFor(() => all(listening)[1]);
    const secondPid = Number(all(started)[1]);
    expect(secondPid).not.toBe(firstPid);
    expect(log()).toContain('O servidor parou sozinho');
    expect((await fetch(`${secondUrl}/api/health`)).status).toBe(200);

    const exited = new Promise<number | null>((resolve) => host.once('exit', resolve));
    host.stdin.write('stop\n');
    expect(await exited).toBe(0);
    expect(log()).toContain('Servidor encerrado de forma limpa (código 0)');
    expect(isAlive(secondPid)).toBe(false);
  }, 90_000);

  it('se o serviço morrer à força, o Windows encerra o Node junto (Job Object)', async () => {
    const { host, all } = startHost();
    await waitFor(() => all(/Server listening at (http:\/\/127\.0\.0\.1:\d+)/)[0]);
    const pid = Number(all(/Servidor iniciado \(processo (\d+)\)/)[0]);
    expect(isAlive(pid)).toBe(true);

    host.kill(); // TerminateProcess no serviço: nada de encerramento limpo

    await waitFor(() => !isAlive(pid), 10_000);
  }, 60_000);

  it('se o Node não abre, tenta de novo em vez de desistir', async () => {
    // Ex.: junção quebrada ou antivírus segurando o node.exe na partida. Antes, o serviço
    // ficava "Em execução" sem Node até alguém reiniciá-lo à mão.
    const dir = newDir();
    const node = join(dir, 'node-que-ainda-nao-existe.exe');
    const { host, log } = startHost({ dir, node, main: fakeServer(dir) });

    await waitFor(() => log().includes('Não foi possível iniciar o Node'));
    copyFileSync(process.execPath, node); // o arquivo aparece depois
    await waitFor(() => log().includes('servidor falso no ar'), 20_000);
    expect(log()).toMatch(/Tentando de novo em 2 s \(tentativa 1\)/);

    const exited = new Promise<number | null>((resolve) => host.once('exit', resolve));
    host.stdin.write('stop\n');
    expect(await exited).toBe(0);
  }, 60_000);

  it('Node que sai sozinho no mesmo instante de uma parada não derruba o serviço', async () => {
    // A pausa de teste segura o supervisor logo depois que o Node saiu sozinho; a parada
    // chega bem nessa hora. Antes, as duas threads usavam o mesmo processo e o serviço caía.
    const dir = newDir();
    const { host, log } = startHost({
      dir,
      main: fakeServer(dir, 1500),
      extraArgs: ['--teste-pausa-ao-sair', '3000'],
    });

    await waitFor(() => log().includes('Pausa de teste'));
    const exited = new Promise<number | null>((resolve) => host.once('exit', resolve));
    host.stdin.write('stop\n');
    expect(await exited).toBe(0);
    expect(log()).toContain('Serviço parado.');
  }, 60_000);

  it('log aberto por outro programa: continua escrevendo e não apaga o histórico', async () => {
    const dir = newDir();
    const logs = join(dir, 'logs');
    mkdirSync(logs);
    // Log atual já no limite da rotação (5 MB) e os 5 antigos, cada um com sua marca.
    writeFileSync(join(logs, 'servico.log'), `${'x'.repeat(100)}\n`.repeat(53_000));
    for (let i = 1; i <= 5; i += 1)
      writeFileSync(join(logs, `servico.${String(i)}.log`), `marca ${String(i)}`);
    // Alguém acompanhando o log (como Get-Content -Wait): aberto sem permitir mover/apagar.
    const holder = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$f = [IO.File]::Open('${join(logs, 'servico.log')}', 'Open', 'Read', 'ReadWrite'); ` +
          "Write-Output 'aberto'; Start-Sleep -Seconds 120",
      ],
      { windowsHide: true },
    );
    try {
      await new Promise<void>((resolve) => {
        holder.stdout.on('data', (chunk: Buffer) => {
          if (chunk.toString().includes('aberto')) resolve();
        });
      });
      const { host, log } = startHost({ dir, main: fakeServer(dir) });
      await waitFor(() => log().includes('servidor falso no ar'), 15_000).catch(() => null);
      const exited = new Promise<number | null>((resolve) => host.once('exit', resolve));
      host.stdin.write('stop\n');
      expect(await exited).toBe(0);

      expect(log()).toContain('servidor falso no ar');
      expect(log()).toContain('Serviço parado.');
      for (let i = 1; i <= 5; i += 1) {
        expect(readFileSync(join(logs, `servico.${String(i)}.log`), 'utf8')).toBe(
          `marca ${String(i)}`,
        );
      }
    } finally {
      holder.kill();
    }
  }, 90_000);
});
