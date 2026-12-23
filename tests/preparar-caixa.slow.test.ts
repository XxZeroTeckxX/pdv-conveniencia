// Kit do caixa: preparar-caixa.ps1 roda no PC do caixa, sem administrador. Aqui ele roda de
// verdade (Windows PowerShell 5.1), com %APPDATA% apontando para uma pasta temporária, um
// instalador falso com o seu .sha256 e um servidor HTTP local no lugar do servidor da loja.
// Sempre sem -Instalar: o teste nunca instala nada neste PC.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '..', 'deploy', 'windows', 'caixa', 'preparar-caixa.ps1');
const SETUP = 'PDV-Conveniencia-Caixa-Setup-v9.9.9.exe';

const dirs: string[] = [];
let server: Server;
let port = 0;
let closedPort = 0;

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** Pasta do kit: o script, um instalador falso e o .sha256 (certo ou errado). */
function makeKit(hashOk = true): string {
  const kit = tempDir('pdv-kit-caixa-');
  cpSync(SCRIPT, join(kit, 'preparar-caixa.ps1'));
  const bytes = Buffer.from('instalador falso para teste');
  writeFileSync(join(kit, SETUP), bytes);
  const hash = hashOk ? createHash('sha256').update(bytes).digest('hex') : '0'.repeat(64);
  writeFileSync(join(kit, `${SETUP}.sha256`), `${hash}  ${SETUP}\n`);
  return kit;
}

interface Run {
  code: number;
  output: string;
}

/** Nome de parâmetro (-Servidor) vai como está; valor vai entre aspas simples. */
const psArg = (value: string): string =>
  /^-[A-Za-z]+$/.test(value) ? value : `'${value.replaceAll("'", "''")}'`;

/**
 * Roda o script de forma assíncrona (o servidor HTTP deste processo precisa responder).
 * Com a saída redirecionada, o PowerShell 5.1 escreve na página de código do console
 * (acentos viram "?"); por isso a saída é trocada para UTF-8 antes de chamar o script.
 */
function runScript(kit: string, appData: string, args: string[]): Promise<Run> {
  const command =
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ' +
    `& $env:PDV_KIT_SCRIPT ${args.map(psArg).join(' ')}`;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      {
        env: { ...process.env, APPDATA: appData, PDV_KIT_SCRIPT: join(kit, 'preparar-caixa.ps1') },
        encoding: 'utf8',
        timeout: 60_000,
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
        resolve({ code, output: `${stdout}\n${stderr}` });
      },
    );
  });
}

const configOf = (appData: string): unknown =>
  JSON.parse(readFileSync(join(appData, 'PDV Conveniência', 'servidor.json'), 'utf8'));

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === '/api/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status: 'ok', version: '9.9.9', environment: 'production' }));
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  // Uma porta que acabou de ficar livre: ninguém responde nela.
  const other = createServer();
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  closedPort = (other.address() as AddressInfo).port;
  await new Promise<void>((resolve) => {
    other.close(() => {
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform !== 'win32')('kit do caixa: preparar-caixa.ps1', () => {
  it('confere o hash, acha o servidor e grava o servidor.json; rodar de novo não regrava', async () => {
    const kit = makeKit();
    const appData = tempDir('pdv-appdata-');
    const args = ['-Servidor', '127.0.0.1', '-IpReserva', '127.0.0.1', '-Porta', String(port)];

    const first = await runScript(kit, appData, args);
    expect(first.output).toContain('SHA-256');
    expect(first.output).toContain('respondeu (versão 9.9.9, ambiente production)');
    expect(first.code).toBe(0);
    expect(configOf(appData)).toEqual({
      servidor: '127.0.0.1',
      ipReserva: '127.0.0.1',
      porta: port,
    });

    const second = await runScript(kit, appData, args);
    expect(second.code).toBe(0);
    expect(second.output).toContain('já estava certo');
    expect(existsSync(join(appData, 'PDV Conveniência', 'servidor.json.anterior'))).toBe(false);
  }, 120_000);

  it('servidor fora do ar: avisa, grava mesmo assim e guarda o arquivo anterior', async () => {
    const kit = makeKit();
    const appData = tempDir('pdv-appdata-');
    await runScript(kit, appData, ['-Servidor', 'PC-ANTIGO', '-Porta', String(closedPort)]);

    const run = await runScript(kit, appData, [
      '-Servidor',
      '127.0.0.1',
      '-Porta',
      String(closedPort),
    ]);
    expect(run.code).toBe(0);
    expect(run.output).toContain('não respondeu');
    expect(configOf(appData)).toEqual({
      servidor: '127.0.0.1',
      ipReserva: null,
      porta: closedPort,
    });
    const previous: unknown = JSON.parse(
      readFileSync(join(appData, 'PDV Conveniência', 'servidor.json.anterior'), 'utf8'),
    );
    expect(previous).toMatchObject({ servidor: 'PC-ANTIGO' });
  }, 120_000);

  it('hash do instalador errado: para sem gravar nada', async () => {
    const kit = makeKit(false);
    const appData = tempDir('pdv-appdata-');
    const run = await runScript(kit, appData, ['-Servidor', '127.0.0.1', '-Porta', String(port)]);
    expect(run.code).not.toBe(0);
    expect(run.output).toContain('PARE: o hash do instalador não bate');
    expect(existsSync(join(appData, 'PDV Conveniência'))).toBe(false);
  }, 60_000);

  it('recusa nome de servidor ou IP que o app não aceitaria', async () => {
    const kit = makeKit();
    const appData = tempDir('pdv-appdata-');
    const badName = await runScript(kit, appData, ['-Servidor', 'http://PC']);
    expect(badName.code).not.toBe(0);
    expect(badName.output).toContain('Servidor inválido');
    const badIp = await runScript(kit, appData, ['-Servidor', 'PC', '-IpReserva', '999.1.1.1']);
    expect(badIp.code).not.toBe(0);
    expect(badIp.output).toContain('IpReserva inválido');
    expect(existsSync(join(appData, 'PDV Conveniência'))).toBe(false);
  }, 60_000);
});
