// Guarda de ambiente: o banco grava o ambiente em que nasceu e o servidor recusa
// abrir banco de outro ambiente. Assim o DEV nunca escreve num banco de produção, nem
// numa cópia dele, por erro de configuração.
import { randomUUID } from 'node:crypto';
import type { Environment } from '../config.ts';
import { AppError } from '../errors.ts';
import { inTransaction, type Database } from './connection.ts';

const ENVIRONMENT_LABELS: Record<string, string> = {
  development: 'desenvolvimento',
  test: 'teste',
  production: 'produção',
};

export function environmentLabel(environment: string): string {
  return ENVIRONMENT_LABELS[environment] ?? environment;
}

/** Ambiente gravado no banco, ou `null` se o banco ainda não tem a tabela `meta` ou o valor. */
export function readDatabaseEnvironment(db: Database): string | null {
  const table = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  if (table === undefined) return null;
  const row = db.prepare("SELECT value FROM meta WHERE key = 'environment'").get();
  return row === undefined ? null : String(row.value);
}

export function assertSameEnvironment(found: string | null, expected: Environment): void {
  if (found !== null && found !== expected) {
    throw new AppError(
      'DB_WRONG_ENVIRONMENT',
      `Este banco foi criado no ambiente de ${environmentLabel(found)} e não pode ser aberto ` +
        `no ambiente de ${environmentLabel(expected)}. Confira o arquivo de configuração.`,
    );
  }
}

/**
 * Grava o ambiente num banco novo, ou confere o de um banco existente.
 * Exige a migração 0001 (tabela `meta`) já aplicada.
 */
export function ensureDatabaseEnvironment(
  db: Database,
  environment: Environment,
  now: () => Date = () => new Date(),
): 'created' | 'verified' {
  const found = readDatabaseEnvironment(db);
  if (found !== null) {
    assertSameEnvironment(found, environment);
    return 'verified';
  }
  inTransaction(db, () => {
    const insert = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    insert.run('environment', environment);
    insert.run('installation_id', randomUUID());
    insert.run('created_at', now().toISOString());
  });
  return 'created';
}
