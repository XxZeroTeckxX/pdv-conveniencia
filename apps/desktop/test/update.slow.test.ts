// Atualização do app do caixa de ponta a ponta, até a porta do instalador:
//  - Electron de verdade contra o servidor da loja de verdade: baixa numa abertura e, na
//    seguinte, mostra que vai instalar;
//  - a linha do cmd.exe que espera o instalador e reabre o app, com programas de verdade e
//    pastas com espaço e acento, como as do Windows do caixa.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cashierAppSignedText } from '@pdv/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CASHIER_INSTALLER_FILE,
  CASHIER_MANIFEST_FILE,
  loadCashierApp,
} from '../../server/src/http/cashier-app-routes.ts';
import { startAuthApp } from '../../server/test/helpers/auth-app.ts';
import { installCommand, REOPENED_FLAG } from '../src/app-updater.ts';

const DESKTOP = join(import.meta.dirname, '..');
const electronPath = createRequire(import.meta.url)('electron') as string;
const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_KEY = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pdv-atualiza-'));
  dirs.push(dir);
  return dir;
}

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

/** Pasta app/caixa de uma release, com um instalador de mentira assinado pela chave do teste. */
function packageWith(versao: string): string {
  const dir = tempDir();
  const installer = Buffer.alloc(2_000_000, `instalador ${versao} `);
  const unsigned = {
    versao,
    tamanho: installer.length,
    sha256: createHash('sha256').update(installer).digest('hex'),
  };
  const assinatura = sign(null, Buffer.from(cashierAppSignedText(unsigned)), privateKey);
  writeFileSync(join(dir, CASHIER_INSTALLER_FILE), installer);
  writeFileSync(
    join(dir, CASHIER_MANIFEST_FILE),
    JSON.stringify({ ...unsigned, assinatura: assinatura.toString('base64') }),
  );
  return dir;
}

/** Abre o app em modo de teste até ele fechar sozinho; devolve as linhas do relatório. */
async function openApp(
  config: string,
  data: string,
  key: string,
  ...args: string[]
): Promise<string[]> {
  const app = spawn(electronPath, [join(appDir, 'main.cjs'), ...args], {
    env: {
      ...process.env,
      PDV_TESTE_RAPIDO: '1',
      PDV_CAIXA_CONFIG: config,
      PDV_CAIXA_DADOS: data,
      PDV_CAIXA_CHAVE: key,
    },
  });
  let output = '';
  app.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  const timer = setTimeout(() => app.kill(), 40_000);
  const code = await new Promise((resolve) => app.once('exit', resolve));
  clearTimeout(timer);
  expect(code, output).toBe(0);
  return output
    .split(/\r?\n/)
    .filter((line) => line.startsWith('PDV_TESTE '))
    .map((line) => line.slice('PDV_TESTE '.length));
}

/** Servidor da loja com este app do caixa (`null`: sistema antigo, sem ele), já no ar. */
async function startStore(cashierVersion: string | null): Promise<string> {
  const webDir = tempDir();
  writeFileSync(join(webDir, 'index.html'), '<title>Loja</title>');
  const cashierApp = cashierVersion === null ? null : loadCashierApp(packageWith(cashierVersion));
  const { app } = await startAuthApp({ extra: { webDir, cashierApp } });
  return app.listen({ host: '127.0.0.1', port: 0 });
}

/** servidor.json apontando para esse servidor. */
function configFor(origin: string): string {
  const file = join(tempDir(), 'servidor.json');
  const porta = Number(new URL(origin).port);
  writeFileSync(file, JSON.stringify({ servidor: '127.0.0.1', ipReserva: null, porta }));
  return file;
}

describe('atualização do app do caixa (Electron)', () => {
  it('baixa do servidor da loja numa abertura e instala na seguinte, antes da tela', async () => {
    const origin = await startStore('999.0.0');
    const config = configFor(origin);
    const data = tempDir();

    const first = await openApp(config, data, PUBLIC_KEY);
    expect(first).toContain('atualizacao pronta 999.0.0');
    expect(first).toContain(`carregou ${origin}`);
    expect(first.find((line) => line.startsWith('navegador '))).toMatch(
      / PDVCaixa\/\d+\.\d+\.\d+$/,
    );

    const second = await openApp(config, data, PUBLIC_KEY);
    expect(second).toEqual(['atualizacao instalando 999.0.0']);

    // A instalação falhou (aqui, de propósito) e o app foi reaberto na versão antiga: abre a
    // loja em vez de tentar de novo na hora; a próxima tentativa é na abertura seguinte.
    const reopened = await openApp(config, data, PUBLIC_KEY, REOPENED_FLAG);
    expect(reopened).toContain('atualizacao a 999.0.0 não instalou (tentativa 1 de 3)');
    expect(reopened).toContain(`carregou ${origin}`);
    expect(await openApp(config, data, PUBLIC_KEY)).toEqual(['atualizacao instalando 999.0.0']);

    // Outra chave (a de um atacante, do ponto de vista do app): não guarda nem instala.
    const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
    const refused = await openApp(config, tempDir(), other.toString('base64'));
    expect(refused).toContain('atualizacao recusada: assinatura não confere');
    expect(refused).toContain(`carregou ${origin}`);
  }, 120_000);

  it('servidor revertido com o caixa fechado: não instala o que foi retirado', async () => {
    const data = tempDir();
    const first = await openApp(configFor(await startStore('999.0.0')), data, PUBLIC_KEY);
    expect(first).toContain('atualizacao pronta 999.0.0');

    // Na abertura seguinte, o servidor já voltou à versão de antes.
    const reverted = await startStore(null);
    const second = await openApp(configFor(reverted), data, PUBLIC_KEY);
    expect(second.join('\n')).not.toContain('instalando');
    expect(second).toContain(`carregou ${reverted}`);
    expect(existsSync(join(data, 'atualizacao'))).toBe(false);
  }, 90_000);
});

/** Compila um programinha que anota em ordem.txt, ao lado dele, o que fez. */
function compile(dir: string, name: string, body: string): string {
  const source = join(dir, `${name}.cs`);
  const exe = join(dir, `${name}.exe`);
  const text =
    'using System.IO; class P { static int Main(string[] a) { ' +
    'var dir = System.AppDomain.CurrentDomain.BaseDirectory; ' +
    `var log = Path.Combine(dir, "ordem.txt"); ${body} } }`;
  writeFileSync(source, text, 'utf8');
  const built = spawnSync(CSC, ['/nologo', '/target:winexe', `/out:${exe}`, source], {
    encoding: 'utf8',
  });
  expect(built.status, built.stdout).toBe(0);
  return exe;
}

describe.skipIf(!existsSync(CSC))('linha que instala e reabre', () => {
  const INSTALLED = 'File.AppendAllText(log, "instalou " + string.Join(" ", a) + ";");';
  const OPENED = 'File.AppendAllText(log, "abriu " + string.Join(" ", a) + ";"); return 0;';
  const PAGE = 'File.AppendAllText(log, "página;"); return 0;';
  const slow = 'System.Threading.Thread.Sleep(1000);';
  const app = 'Path.Combine(dir, "caixa.exe")';
  const reopened = `abriu ${REOPENED_FLAG};`;

  it.each([
    [
      'instalador que termina bem: o app abre',
      `${slow} ${INSTALLED} return 0;`,
      `instalou --updated;${reopened}`,
    ],
    [
      'instalador que falha antes de mexer no programa: o app abre',
      `${slow} ${INSTALLED} return 1;`,
      `instalou --updated;${reopened}`,
    ],
    // Sem o arquivo, o `start` do cmd mostraria um erro numa janela que ninguém vê, à espera
    // de um OK, e o app nunca reabriria.
    ['instalador que o antivírus tirou: o app abre', null, reopened],
    // O instalador de verdade tira a versão antiga antes de copiar a nova. Se falhar entre as
    // duas coisas, não sobra programa nenhum.
    [
      'instalador que tira o programa e falha: roda de novo e o app abre',
      `${INSTALLED} if (File.Exists(${app})) { File.Delete(${app}); return 2; } ` +
        `File.Copy(Path.Combine(dir, "nova.exe"), ${app}); return 0;`,
      `instalou --updated;instalou --updated;${reopened}`,
    ],
    [
      'instalador que tira o programa e nunca termina: abre a página de instalar',
      `${INSTALLED} File.Delete(${app}); return 2;`,
      'instalou --updated;instalou --updated;página;',
    ],
  ])(
    '%s',
    async (_name, installerBody, expected) => {
      const dir = join(tempDir(), 'Zé & Cia (Conveniência)');
      mkdirSync(dir);
      const log = join(dir, 'ordem.txt');
      const installer =
        installerBody === null
          ? join(dir, 'instalador.exe')
          : compile(dir, 'instalador', installerBody);
      const appExe = compile(dir, 'caixa', OPENED);
      cpSync(appExe, join(dir, 'nova.exe'));
      // No lugar do endereço da página, um programa: o teste não abre o navegador deste PC.
      const command = installCommand(installer, appExe, compile(dir, 'pagina', PAGE));
      if (command === null) throw new Error('caminho recusado');
      // Igual ao main.ts: solto do app, sem janela, a linha sem aspas a mais do Node.
      const shell = spawn('C:\\Windows\\System32\\cmd.exe', [command], {
        cwd: tmpdir(),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      try {
        await expect
          .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 10_000 })
          .toBe(expected);
      } finally {
        if (shell.exitCode === null) shell.kill();
      }
    },
    40_000,
  );
});
