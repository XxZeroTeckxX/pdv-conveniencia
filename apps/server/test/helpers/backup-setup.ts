import { afterEach } from 'vitest';
import {
  BackupService,
  inlinePackageRunner,
  type PackageTaskRunner,
} from '../../src/backups/backup-service.ts';
import type { Database } from '../../src/db/connection.ts';
import { DatabaseHandle } from '../../src/db/database-handle.ts';
import { DEFAULT_MIGRATIONS_DIR, loadMigrations } from '../../src/db/migrations.ts';
import { openAppDatabase } from '../../src/db/open-app-database.ts';
import { createSampleDatabase } from './sample-db.ts';
import { makeTempDir } from './temp-dir.ts';
import { testConfig } from './test-config.ts';

const handles: DatabaseHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

export interface BackupSetupOptions {
  rows?: number;
  migrationsDir?: string;
  /** `false` = instalação nova, sem banco ainda. */
  withDatabase?: boolean;
  runTask?: PackageTaskRunner;
  /** Permite ao teste interceptar a abertura do banco (ex.: simular falha). */
  openDatabase?: (real: () => Database) => () => Database;
  dataDir?: string;
  /** Versão do app que faz os backups (vai no manifesto). Padrão: 0.2.0. */
  appVersion?: string;
  /** Espaço livre no disco, em bytes (padrão: o de verdade). */
  freeBytes?: (dir: string) => number;
  /** O que iria para o log do servidor. */
  onProblem?: (message: string) => void;
}

/** Serviço de backup num diretório temporário, com relógio controlado pelo teste. */
export function setupBackups(options: BackupSetupOptions = {}) {
  const dataDir = options.dataDir ?? makeTempDir();
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const config = testConfig(dataDir);
  const handle = new DatabaseHandle(
    options.withDatabase === false
      ? null
      : createSampleDatabase(dataDir, options.rows ?? 10, 'test', migrationsDir).db,
  );
  handles.push(handle);
  const clock = { time: new Date('2026-12-18T10:00:00.000Z') };
  const maintenanceLog: boolean[] = [];
  const realOpen = () => openAppDatabase(config, '0.2.0', migrationsDir).db;
  const service = new BackupService({
    dataDir,
    environment: 'test',
    appVersion: options.appVersion ?? '0.2.0',
    migrations: loadMigrations(migrationsDir),
    database: handle,
    openDatabase: options.openDatabase ? options.openDatabase(realOpen) : realOpen,
    now: () => new Date(clock.time),
    runTask: options.runTask ?? inlinePackageRunner,
    onMaintenanceChange: (active) => maintenanceLog.push(active),
    ...(options.freeBytes ? { freeBytes: options.freeBytes } : {}),
    ...(options.onProblem ? { onProblem: options.onProblem } : {}),
  });
  const advance = (minutes: number): void => {
    clock.time = new Date(clock.time.getTime() + minutes * 60_000);
  };
  const addRows = (count: number): void => {
    const insert = handle.current.prepare('INSERT INTO sample (amount_cents) VALUES (?)');
    for (let i = 0; i < count; i += 1) insert.run(100);
  };
  return { service, handle, clock, advance, addRows, dataDir, maintenanceLog };
}
