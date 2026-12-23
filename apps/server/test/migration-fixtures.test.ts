// Cada banco de exemplo guardado por versão
// (scripts/make-db-fixture.ts) migra até o esquema atual sem perder nenhuma linha.
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.ts';
import { loadMigrations } from '../src/db/migrations.ts';
import { openAppDatabase } from '../src/db/open-app-database.ts';
import { makeTempDir } from './helpers/temp-dir.ts';
import { testConfig } from './helpers/test-config.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'databases');

interface Expected {
  appVersion: string;
  schemaVersion: number;
  counts: Record<string, number>;
}

const fixtures = readdirSync(FIXTURES)
  .filter((name) => name.endsWith('.json'))
  .map((name) => ({
    name,
    file: join(FIXTURES, name.replace(/\.json$/, '.sqlite')),
    expected: JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as Expected,
  }));

/** Os caixas, linha por linha; vazio nos bancos de antes do caixa. */
function cashSessions(source: Database | string): unknown[] {
  const db = typeof source === 'string' ? new DatabaseSync(source, { readOnly: true }) : source;
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cash_sessions'").get();
    return exists === undefined ? [] : db.prepare('SELECT * FROM cash_sessions ORDER BY id').all();
  } finally {
    if (typeof source === 'string') db.close();
  }
}

const opened: Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) if (db.isOpen) db.close();
});

describe('bancos de exemplo de cada versão', () => {
  it('existem os bancos das versões já lançadas', () => {
    expect(fixtures.map((f) => f.expected.appVersion)).toEqual(
      expect.arrayContaining([
        '0.3.1',
        '0.4.0',
        '0.5.0',
        '0.6.0',
        '0.7.0',
        '0.8.0',
        '0.9.0',
        '0.10.0',
        '0.11.0',
      ]),
    );
  });

  it.each(fixtures)('$name migra até o esquema atual sem perder linhas', ({ file, expected }) => {
    const dataDir = makeTempDir();
    mkdirSync(join(dataDir, 'db'));
    copyFileSync(file, join(dataDir, 'db', 'pdv.sqlite'));
    const latest = loadMigrations().length;
    const cashBefore = cashSessions(join(dataDir, 'db', 'pdv.sqlite'));

    const { db, schemaVersion, appliedMigrations } = openAppDatabase(testConfig(dataDir), '9.9.9');
    opened.push(db);

    expect(schemaVersion).toBe(latest);
    expect(appliedMigrations).toEqual(
      Array.from(
        { length: latest - expected.schemaVersion },
        (_, i) => expected.schemaVersion + i + 1,
      ),
    );
    for (const [table, count] of Object.entries(expected.counts)) {
      const now = Number(db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()?.n);
      expect(now, table).toBe(table === 'schema_migrations' ? latest : count);
    }
    // Nada aponta para uma linha que não existe, e a tabela refeita (0012) ficou igual.
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(cashSessions(db)).toEqual(cashBefore);
  });
});
