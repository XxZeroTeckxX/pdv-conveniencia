// Sequência de abertura do banco ao iniciar o servidor.
import type { ServerConfig } from '../config.ts';
import { dataPaths, ensureDataDirs } from '../data-paths.ts';
import { openDatabase, type Database } from './connection.ts';
import {
  assertSameEnvironment,
  ensureDatabaseEnvironment,
  readDatabaseEnvironment,
} from './environment.ts';
import {
  applyMigrations,
  DEFAULT_MIGRATIONS_DIR,
  getMigrationStatus,
  loadMigrations,
} from './migrations.ts';

export interface OpenedDatabase {
  db: Database;
  schemaVersion: number;
  appliedMigrations: number[];
}

export interface OpenAppDatabaseOptions {
  migrationsDir?: string;
  /**
   * Chamado quando um banco com dados tem migrações pendentes, antes de aplicá-las: é aqui
   * que o servidor faz o backup pré-atualização. Se lançar erro, nenhuma migração
   * roda e o banco fica como estava.
   */
  beforeMigrations?: (pending: { from: number; to: number }) => void;
}

/**
 * 1. Abre o arquivo com os pragmas do projeto (connection.ts).
 * 2. Se o banco já tem ambiente gravado, confere **antes** de migrar: banco de outro
 *    ambiente não é alterado.
 * 3. Banco com dados e migrações pendentes: backup pré-atualização (via `beforeMigrations`).
 * 4. Aplica as migrações pendentes.
 * 5. Grava o ambiente (banco novo) ou confere de novo.
 */
export function openAppDatabase(
  config: ServerConfig,
  appVersion: string,
  options: OpenAppDatabaseOptions | string = {},
): OpenedDatabase {
  const { migrationsDir = DEFAULT_MIGRATIONS_DIR, beforeMigrations } =
    typeof options === 'string' ? { migrationsDir: options } : options;
  const paths = dataPaths(config.dataDir);
  ensureDataDirs(paths);
  const db = openDatabase(paths.dbFile);
  try {
    assertSameEnvironment(readDatabaseEnvironment(db), config.environment);
    const migrations = loadMigrations(migrationsDir);
    const status = getMigrationStatus(db, migrations);
    if (status.current > 0 && status.pending.length > 0) {
      beforeMigrations?.({ from: status.current, to: status.latest });
    }
    const appliedMigrations = applyMigrations(db, migrations, appVersion);
    ensureDatabaseEnvironment(db, config.environment);
    return { db, schemaVersion: migrations.length, appliedMigrations };
  } catch (error) {
    db.close();
    throw error;
  }
}
