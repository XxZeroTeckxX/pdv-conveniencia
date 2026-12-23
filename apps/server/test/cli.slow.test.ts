// Linha de comando de ponta a ponta (processos de verdade). Lento: fica fora do
// check:fast e roda no npm run check.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { verifyPin } from '../src/auth/pin.ts';
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db/connection.ts';
import { openAppDatabase } from '../src/db/open-app-database.ts';
import { createUser } from '../src/users/users.ts';
import { createSampleDatabase } from './helpers/sample-db.ts';
import { startServerProcess, writeTestConfig } from './helpers/server-process.ts';
import { makeTempDir } from './helpers/temp-dir.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');

function cli(configFile: string | null, ...args: string[]) {
  const fullArgs = configFile === null ? args : ['--config', configFile, ...args];
  return spawnSync(process.execPath, [CLI, ...fullArgs], { encoding: 'utf8', windowsHide: true });
}

/** Pasta com config.json e um banco de exemplo em ./dados. */
function installation(rows: number) {
  const dir = makeTempDir();
  const configFile = writeTestConfig(dir);
  const sample = createSampleDatabase(join(dir, 'dados'), rows);
  sample.db.close();
  return { dir, configFile, dbFile: sample.dbFile };
}

function countSample(dbFile: string): number {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return Number(db.prepare('SELECT COUNT(*) AS n FROM sample').get()?.n);
  } finally {
    db.close();
  }
}

describe('linha de comando', () => {
  it('sem comando mostra a ajuda e sai com código 2', () => {
    const result = cli(null);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Uso: node apps/server/src/cli.ts');
  });

  it('backup, list e verify', () => {
    const { configFile } = installation(12);
    const backup = cli(configFile, 'backup');
    expect(backup.status).toBe(0);
    const path = /Backup criado: (.+\.zip)/.exec(backup.stdout)?.[1] ?? '';
    expect(existsSync(path)).toBe(true);

    const list = cli(configFile, 'list');
    expect(list.status).toBe(0);
    expect(list.stdout).toContain('manual (1):');
    expect(list.stdout).toContain(path);

    const verify = cli(configFile, 'verify', '--arquivo', path);
    expect(verify.status).toBe(0);
    expect(verify.stdout).toContain('Backup íntegro e compatível');
    expect(verify.stdout).toContain('"sample":12');
  });

  it('export e restore numa instalação nova devolvem os mesmos dados', () => {
    const original = installation(33);
    const destination = join(makeTempDir(), 'para-o-drive.zip');
    expect(cli(original.configFile, 'export', '--para', destination).status).toBe(0);

    const freshDir = makeTempDir();
    const freshConfig = writeTestConfig(freshDir);
    const restore = cli(freshConfig, 'restore', '--arquivo', destination);
    expect(restore.status).toBe(0);
    expect(restore.stdout).toContain('Restaurado o backup de');
    expect(countSample(join(freshDir, 'dados', 'db', 'pdv.sqlite'))).toBe(33);
  });

  it('verify recusa arquivo corrompido', () => {
    const { configFile } = installation(300);
    const path = /Backup criado: (.+\.zip)/.exec(cli(configFile, 'backup').stdout)?.[1] ?? '';
    const bytes = readFileSync(path);
    const middle = Math.floor(bytes.length / 2);
    bytes[middle] = (bytes[middle] ?? 0) ^ 0xff;
    writeFileSync(path, bytes);
    const verify = cli(configFile, 'verify', '--arquivo', path);
    expect(verify.status).toBe(1);
    expect(verify.stderr).toMatch(/^Erro: /);
  });

  it('recusa restaurar com o servidor rodando', async () => {
    const { configFile } = installation(5);
    const path = /Backup criado: (.+\.zip)/.exec(cli(configFile, 'backup').stdout)?.[1] ?? '';
    const server = await startServerProcess(configFile);
    try {
      const restore = cli(configFile, 'restore', '--arquivo', path);
      expect(restore.status).toBe(1);
      expect(restore.stderr).toContain('Pare o serviço do PDV');
    } finally {
      await server.stop();
    }
  });

  it('banco vazio: copiar, exportar e trocar o PIN recusam, sem criar uma loja nova', () => {
    const { dir, configFile, dbFile } = installation(3);
    writeFileSync(dbFile, '');
    for (const args of [
      ['backup'],
      ['export', '--para', join(dir, 'x.zip')],
      ['reset-pin', '--usuario', 'Caio'],
    ]) {
      const result = cli(configFile, ...args);
      expect(result.stderr, args[0]).toContain('está vazio');
      expect(result.status, args[0]).toBe(1);
      expect(readFileSync(dbFile), args[0]).toHaveLength(0);
    }
    expect(existsSync(join(dir, 'x.zip'))).toBe(false);
  });

  it('banco atual danificado: explica a opção e, com ela, restaura', () => {
    const { configFile, dbFile } = installation(9);
    const path = /Backup criado: (.+\.zip)/.exec(cli(configFile, 'backup').stdout)?.[1] ?? '';
    writeFileSync(dbFile, Buffer.alloc(8192, 0x41));

    const refused = cli(configFile, 'restore', '--arquivo', path);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('--banco-danificado');

    const restored = cli(configFile, 'restore', '--arquivo', path, '--banco-danificado');
    expect(restored.status).toBe(0);
    expect(restored.stdout).toContain('Arquivos do banco danificado guardados em');
    expect(countSample(dbFile)).toBe(9);
  });
});

/** Cria um usuário direto no banco da instalação (como se viesse da tela). */
async function addUserTo(dbFile: string, name: string, role: 'admin' | 'owner', pin: string) {
  const db = openDatabase(dbFile);
  try {
    await createUser(db, { name, role, pin }, SYSTEM_ACTOR, new Date());
  } finally {
    db.close();
  }
}

function readAudit(dbFile: string): { actor: string; action: string }[] {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return db.prepare('SELECT actor, action FROM audit_log ORDER BY id').all() as {
      actor: string;
      action: string;
    }[];
  } finally {
    db.close();
  }
}

function pinHashOf(dbFile: string, name: string): string {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return String(db.prepare('SELECT pin_hash FROM users WHERE name = ?').get(name)?.pin_hash);
  } finally {
    db.close();
  }
}

describe('linha de comando: PIN esquecido', () => {
  it('reset-pin pede o PIN novo duas vezes, redefine e registra na auditoria', async () => {
    const { configFile, dbFile } = installation(1);
    await addUserTo(dbFile, 'Caio', 'admin', '1111');
    const result = spawnSync(
      process.execPath,
      [CLI, '--config', configFile, 'reset-pin', '--usuario', 'caio'],
      { encoding: 'utf8', windowsHide: true, input: '5678\n5678\n' },
    );
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('PIN de Caio redefinido.');
    expect(await verifyPin('5678', pinHashOf(dbFile, 'Caio'))).toBe(true);
    expect(readAudit(dbFile).at(-1)).toEqual({ actor: 'linha de comando', action: 'pin_reset' });
  });

  it('PINs diferentes ou usuário inexistente não mudam nada', async () => {
    const { configFile, dbFile } = installation(1);
    await addUserTo(dbFile, 'Caio', 'admin', '1111');
    const before = pinHashOf(dbFile, 'Caio');
    const mismatch = spawnSync(
      process.execPath,
      [CLI, '--config', configFile, 'reset-pin', '--usuario', 'Caio'],
      { encoding: 'utf8', windowsHide: true, input: '5678\n8765\n' },
    );
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain('Os dois PINs não conferem');
    const unknown = spawnSync(
      process.execPath,
      [CLI, '--config', configFile, 'reset-pin', '--usuario', 'Ninguém'],
      { encoding: 'utf8', windowsHide: true, input: '5678\n5678\n' },
    );
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('Usuários: Caio.');
    expect(pinHashOf(dbFile, 'Caio')).toBe(before);
  });

  it('restore pela linha de comando fica na auditoria do banco restaurado', () => {
    const original = installation(5);
    const destination = join(makeTempDir(), 'para-o-drive.zip');
    expect(cli(original.configFile, 'export', '--para', destination).status).toBe(0);
    expect(cli(original.configFile, 'restore', '--arquivo', destination).status).toBe(0);
    expect(readAudit(original.dbFile).at(-1)).toEqual({
      actor: 'linha de comando',
      action: 'restore_completed',
    });
  });
});

describe('linha de comando: dados de exemplo', () => {
  it('seed só no DEV, uma vez só', () => {
    const dir = makeTempDir();
    const devConfig = writeTestConfig(dir, { environment: 'development', allowSeed: true });
    openAppDatabase(loadConfig(devConfig), '0.5.0').db.close();

    const first = cli(devConfig, 'seed');
    expect(first.stderr).toBe('');
    expect(first.stdout).toContain(
      'Dados de exemplo criados: 33 produtos, 5 entradas de estoque e 5 vendas.',
    );
    const second = cli(devConfig, 'seed');
    expect(second.stdout).toContain('nada foi criado');

    const { configFile } = installation(1);
    const refused = cli(configFile, 'seed');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('só no ambiente de desenvolvimento');
  });
});
