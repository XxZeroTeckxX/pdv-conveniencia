// O servidor empacotado (como vai na release) funciona sem o repositório: sobe, faz o
// backup automático pelo worker empacotado, a linha de comando e o deploy respondem.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMigrations } from '../apps/server/src/db/migrations.ts';
import { writeChecksums } from '../apps/server/src/deploy/package-files.ts';
import {
  CASHIER_INSTALLER_FILE,
  CASHIER_MANIFEST_FILE,
} from '../apps/server/src/http/cashier-app-routes.ts';
import { startServerProcess, waitFor } from '../apps/server/test/helpers/server-process.ts';
import { bundleServer } from '../scripts/release.ts';

const ROOT = join(import.meta.dirname, '..');
let pkg = '';
/** Instalador de mentira: aqui só importa que o servidor o ache e o entregue inteiro. */
const CASHIER_INSTALLER = 'instalador do caixa';
const CASHIER_MANIFEST = {
  versao: '9.9.9',
  tamanho: CASHIER_INSTALLER.length,
  sha256: 'a'.repeat(64),
  assinatura: `${'A'.repeat(86)}==`,
  endereco: 'http://192.168.0.50:8470',
};

beforeAll(async () => {
  pkg = mkdtempSync(join(tmpdir(), 'pdv-pacote-'));
  await bundleServer(join(pkg, 'app', 'server'), '9.9.9');
  cpSync(join(ROOT, 'apps', 'server', 'migrations'), join(pkg, 'app', 'migrations'), {
    recursive: true,
  });
  writeFileSync(join(pkg, 'app', 'package.json'), '{ "type": "module" }\n');
  mkdirSync(join(pkg, 'app', 'caixa'));
  writeFileSync(join(pkg, 'app', 'caixa', CASHIER_INSTALLER_FILE), CASHIER_INSTALLER);
  writeFileSync(join(pkg, 'app', 'caixa', CASHIER_MANIFEST_FILE), JSON.stringify(CASHIER_MANIFEST));
  writeFileSync(
    join(pkg, 'pacote.json'),
    JSON.stringify({
      produto: 'pdv-conveniencia-servidor',
      versao: '9.9.9',
      node: '26.13.0',
      geradoEm: '2026-12-18T21:00:00.000Z',
    }),
  );
  writeChecksums(pkg);
}, 120_000);

afterAll(() => {
  rmSync(pkg, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function writeConfig(dir: string): string {
  const file = join(dir, 'config.json');
  writeFileSync(
    file,
    JSON.stringify({
      environment: 'test',
      host: '127.0.0.1',
      port: 0,
      dataDir: './dados',
      allowSeed: false,
    }),
  );
  return file;
}

describe('servidor empacotado (release)', () => {
  it('gera main, cli, deploy e worker sem precisar de node_modules', () => {
    expect(readdirSync(join(pkg, 'app', 'server')).sort()).toEqual([
      'backup-worker.mjs',
      'cli.mjs',
      'deploy.mjs',
      'main.mjs',
    ]);
  });

  it('sobe com a versão gravada, aplica as migrações e faz o backup pelo worker', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pdv-release-'));
    try {
      const server = await startServerProcess(
        writeConfig(dir),
        [],
        join(pkg, 'app', 'server', 'main.mjs'),
      );
      try {
        const health = (await (await fetch(`${server.url}/api/health`)).json()) as Record<
          string,
          unknown
        >;
        expect(health).toMatchObject({
          status: 'ok',
          version: '9.9.9',
          schemaVersion: loadMigrations().length,
        });
        // O instalador do caixa que veio no pacote.
        const cashier = await fetch(`${server.url}/api/cashier-app`);
        expect(await cashier.json()).toEqual(CASHIER_MANIFEST);
        const download = await fetch(`${server.url}/instalar/app-do-caixa.exe`);
        expect(await download.text()).toBe(CASHIER_INSTALLER);
        const autoDir = join(dir, 'dados', 'backups', 'auto');
        await waitFor(
          () => existsSync(autoDir) && readdirSync(autoDir).some((f) => f.endsWith('.zip')),
        );
      } finally {
        await server.stop();
      }

      const list = spawnSync(
        process.execPath,
        [join(pkg, 'app', 'server', 'cli.mjs'), '--config', join(dir, 'config.json'), 'list'],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(list.status).toBe(0);
      expect(list.stdout).toContain('automático (1):');
      expect(list.stdout).toContain('v9.9.9');
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 60_000);

  it('o deploy confere o próprio pacote', () => {
    const result = spawnSync(
      process.execPath,
      [join(pkg, 'app', 'server', 'deploy.mjs'), 'verificar-pacote'],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(result.stdout).toContain('Pacote íntegro: versão 9.9.9');
    expect(result.status).toBe(0);
  });
});
