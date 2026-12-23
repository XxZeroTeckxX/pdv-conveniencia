import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { BackupService } from '../src/backups/backup-service.ts';
import { openWithPreUpdateBackup } from '../src/backups/pre-update-backup.ts';
import type { Database } from '../src/db/connection.ts';
import { dataPaths } from '../src/data-paths.ts';
import { setupBackups } from './helpers/backup-setup.ts';
import { sampleTotals } from './helpers/sample-db.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';
import { testConfig } from './helpers/test-config.ts';

const real0001 = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '0001_init.sql'),
  'utf8',
);

function migrationSets() {
  const v1 = writeFiles(join(makeTempDir(), 'v1'), { '0001_init.sql': real0001 });
  const v2 = writeFiles(join(makeTempDir(), 'v2'), {
    '0001_init.sql': real0001,
    '0002_extra.sql': 'CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT;',
  });
  return { v1, v2 };
}

const opened: Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) if (db.isOpen) db.close();
});

function schemaVersionOnDisk(dataDir: string): number {
  const db = new DatabaseSync(dataPaths(dataDir).dbFile, { readOnly: true });
  try {
    return Number(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v);
  } finally {
    db.close();
  }
}

describe('backup pré-atualização automático', () => {
  it('com migração pendente, faz o backup íntegro do estado antigo antes de migrar', () => {
    const { v1, v2 } = migrationSets();
    const { service, handle, dataDir } = setupBackups({ rows: 7, migrationsDir: v1 });
    handle.close();
    const messages: string[] = [];

    const { db, appliedMigrations } = openWithPreUpdateBackup(
      testConfig(dataDir),
      '0.3.0',
      service,
      (message) => messages.push(message),
      v2,
    );
    opened.push(db);

    const backups = service.listBackups('pre-update');
    expect(backups).toHaveLength(1);
    expect(backups[0]?.manifest).toMatchObject({ kind: 'pre-update', schemaVersion: 1 });
    expect(backups[0]?.manifest?.tableCounts.sample).toBe(7);
    expect(appliedMigrations).toEqual([2]);
    expect(sampleTotals(db).count).toBe(7);
    expect(messages[0]).toMatch(/esquema 1 → 2: pdv-backup_.*_pre-update_/);
    expect(service.listBackups('auto')).toHaveLength(0);
  });

  it('sem migração pendente, não faz backup', () => {
    const { service, handle, dataDir } = setupBackups({ rows: 3 });
    handle.close();
    opened.push(openWithPreUpdateBackup(testConfig(dataDir), '0.3.0', service).db);
    expect(service.listBackups('pre-update')).toHaveLength(0);
  });

  it('banco novo, sem dados, não precisa de backup', () => {
    const { service } = setupBackups({ withDatabase: false });
    const dataDir = makeTempDir();
    opened.push(openWithPreUpdateBackup(testConfig(dataDir), '0.3.0', service).db);
    expect(service.listBackups('pre-update')).toHaveLength(0);
  });

  it('se o backup falhar, nenhuma migração roda e o banco fica como estava', () => {
    const { v1, v2 } = migrationSets();
    const { handle, dataDir } = setupBackups({ rows: 4, migrationsDir: v1 });
    handle.close();
    const failing = {
      listBackups: () => [],
      createBackupNow: () => {
        throw new Error('disco cheio (simulado)');
      },
    } as unknown as BackupService;

    expect(() =>
      openWithPreUpdateBackup(testConfig(dataDir), '0.3.0', failing, undefined, v2),
    ).toThrow(/disco cheio/);
    expect(schemaVersionOnDisk(dataDir)).toBe(1);
  });

  it('migração que falha em toda tentativa não apaga o backup da versão anterior', () => {
    // A versão nova tem uma migração que funciona (0002) e outra que falha (0003). O serviço
    // do Windows reinicia o servidor várias vezes; cada início não pode gerar um backup novo,
    // senão a rotação (5 pré-atualização) apaga o backup feito antes da atualização.
    const { v1 } = migrationSets();
    const broken = writeFiles(join(makeTempDir(), 'quebrada'), {
      '0001_init.sql': real0001,
      '0002_extra.sql': 'CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT;',
      '0003_quebrada.sql': 'INSERT INTO tabela_que_nao_existe VALUES (1);',
    });
    const old = setupBackups({ rows: 5, migrationsDir: v1, appVersion: '0.3.0' });
    const before = old.service.createBackupNow('pre-update');
    old.handle.close();
    const current = setupBackups({
      dataDir: old.dataDir,
      withDatabase: false,
      migrationsDir: broken,
      appVersion: '0.4.0',
    });

    for (let attempt = 1; attempt <= 7; attempt += 1) {
      current.advance(1);
      expect(() =>
        openWithPreUpdateBackup(
          testConfig(old.dataDir),
          '0.4.0',
          current.service,
          undefined,
          broken,
        ),
      ).toThrow(/0003_quebrada falhou/);
    }

    const names = current.service.listBackups('pre-update').map((entry) => entry.fileName);
    expect(names).toContain(before.fileName);
    // Um backup no esquema 1 (antes da 0002) e outro no esquema 2; depois, não repete.
    expect(names).toHaveLength(3);
    expect(schemaVersionOnDisk(old.dataDir)).toBe(2);
  });

  it('conta nos 5 backups pré-atualização, não nos 6 automáticos', () => {
    const { service, advance } = setupBackups({ rows: 1 });
    for (let i = 0; i < 7; i += 1) {
      service.createBackupNow('pre-update');
      advance(1);
    }
    expect(service.listBackups('pre-update')).toHaveLength(5);
    expect(service.listBackups('auto')).toHaveLength(0);
  });
});
