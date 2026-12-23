import type { Environment } from '../../src/config.ts';
import { dataPaths } from '../../src/data-paths.ts';
import type { Database } from '../../src/db/connection.ts';
import { openAppDatabase } from '../../src/db/open-app-database.ts';
import { testConfig } from './test-config.ts';

export interface SampleDatabase {
  db: Database;
  dbFile: string;
  schemaVersion: number;
}

/**
 * Banco do PDV de verdade (migrações + ambiente) com uma tabela de exemplo `sample`,
 * para os testes de backup conferirem que os dados atravessam intactos.
 */
export function createSampleDatabase(
  dataDir: string,
  rows = 50,
  environment: Environment = 'test',
  migrationsDir?: string,
): SampleDatabase {
  const config = testConfig(dataDir, environment);
  const { db, schemaVersion } =
    migrationsDir === undefined
      ? openAppDatabase(config, '0.2.0')
      : openAppDatabase(config, '0.2.0', migrationsDir);
  db.exec(
    'CREATE TABLE IF NOT EXISTS sample (id INTEGER PRIMARY KEY, amount_cents INTEGER NOT NULL) STRICT',
  );
  const insert = db.prepare('INSERT INTO sample (amount_cents) VALUES (?)');
  for (let i = 1; i <= rows; i += 1) insert.run(i * 7);
  return { db, dbFile: dataPaths(dataDir).dbFile, schemaVersion };
}

export function sampleTotals(db: Database): { count: number; sum: number } {
  const row = db.prepare('SELECT COUNT(*) AS count, TOTAL(amount_cents) AS sum FROM sample').get();
  return { count: Number(row?.count), sum: Number(row?.sum) };
}
