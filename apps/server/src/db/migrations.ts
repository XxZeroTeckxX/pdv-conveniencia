// Migrações versionadas:
// - arquivos `NNNN_nome.sql` numerados de 1 em diante, sem buracos;
// - cada uma roda numa transação: aplica inteira ou não aplica;
// - migração já aplicada nunca muda (o checksum é conferido sempre que o banco abre);
// - banco com esquema mais novo que o app não é aberto.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS_DIR } from '../app-layout.ts';
import { AppError } from '../errors.ts';
import { inTransaction, type Database } from './connection.ts';

export const DEFAULT_MIGRATIONS_DIR = MIGRATIONS_DIR;

const FILE_NAME = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrationStatus {
  current: number;
  latest: number;
  pending: Migration[];
}

/** Fins de linha e BOM não mudam o checksum (o arquivo pode vir com CRLF no Windows). */
function normalizeSql(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

export function checksumOf(sql: string): string {
  return createHash('sha256').update(normalizeSql(sql), 'utf8').digest('hex');
}

export function loadMigrations(dir: string = DEFAULT_MIGRATIONS_DIR): Migration[] {
  const migrations: Migration[] = [];
  for (const fileName of readdirSync(dir).filter((name) => name.endsWith('.sql'))) {
    const match = FILE_NAME.exec(fileName);
    if (!match?.[1] || !match[2]) {
      throw new AppError(
        'MIGRATION_BAD_NAME',
        `Nome de migração fora do padrão NNNN_nome.sql: ${fileName}`,
      );
    }
    const sql = normalizeSql(readFileSync(join(dir, fileName), 'utf8'));
    migrations.push({
      version: Number(match[1]),
      name: match[2],
      sql,
      checksum: checksumOf(sql),
    });
  }
  migrations.sort((a, b) => a.version - b.version);
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new AppError(
        'MIGRATION_SEQUENCE',
        `Migrações precisam ser numeradas 0001, 0002, ... sem buracos nem repetição ` +
          `(esperada ${String(index + 1).padStart(4, '0')}, encontrada ` +
          `${String(migration.version).padStart(4, '0')}_${migration.name}).`,
      );
    }
  });
  return migrations;
}

function ensureMigrationsTable(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      app_version TEXT NOT NULL
    ) STRICT
  `);
}

interface AppliedRow {
  version: number;
  name: string;
  checksum: string;
}

function readApplied(db: Database): AppliedRow[] {
  return db
    .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
    .all()
    .map((row) => ({
      version: Number(row.version),
      name: String(row.name),
      checksum: String(row.checksum),
    }));
}

/** Confere o que já foi aplicado contra os arquivos e diz o que falta. */
export function getMigrationStatus(
  db: Database,
  migrations: readonly Migration[],
): MigrationStatus {
  ensureMigrationsTable(db);
  const applied = readApplied(db);
  const latest = migrations.length;
  const current = applied.length === 0 ? 0 : (applied.at(-1)?.version ?? 0);

  if (current > latest) {
    throw new AppError(
      'DB_NEWER_THAN_APP',
      `O banco está na versão de esquema ${String(current)}, mais nova que a deste programa ` +
        `(${String(latest)}). Atualize o programa antes de abrir este banco.`,
    );
  }
  applied.forEach((row, index) => {
    const file = migrations[index];
    if (row.version !== index + 1 || file === undefined) {
      throw new AppError('MIGRATION_HISTORY', 'O histórico de migrações do banco tem buracos.');
    }
    if (row.checksum !== file.checksum || row.name !== file.name) {
      throw new AppError(
        'MIGRATION_CHANGED',
        `A migração ${String(row.version).padStart(4, '0')}_${row.name} foi alterada ` +
          'depois de aplicada. Migração publicada nunca muda: crie uma nova.',
      );
    }
  });
  return { current, latest, pending: migrations.slice(current) };
}

/** Aplica as migrações pendentes, uma transação por migração. Devolve as versões aplicadas. */
export function applyMigrations(
  db: Database,
  migrations: readonly Migration[],
  appVersion: string,
  now: () => Date = () => new Date(),
): number[] {
  const { pending } = getMigrationStatus(db, migrations);
  const insert = db.prepare(
    'INSERT INTO schema_migrations (version, name, checksum, applied_at, app_version) ' +
      'VALUES (?, ?, ?, ?, ?)',
  );
  for (const migration of pending) {
    try {
      inTransaction(db, () => {
        db.exec(migration.sql);
        insert.run(
          migration.version,
          migration.name,
          migration.checksum,
          now().toISOString(),
          appVersion,
        );
      });
    } catch (error) {
      throw new AppError(
        'MIGRATION_FAILED',
        `A migração ${String(migration.version).padStart(4, '0')}_${migration.name} falhou ` +
          `e foi desfeita: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  return pending.map((migration) => migration.version);
}
