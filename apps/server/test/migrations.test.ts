import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Database } from '../src/db/connection.ts';
import {
  applyMigrations,
  checksumOf,
  getMigrationStatus,
  loadMigrations,
} from '../src/db/migrations.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';

const V1 = {
  '0001_products.sql': `
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      price_cents INTEGER NOT NULL
    ) STRICT;`,
};

// Muda a tabela pelo padrão de reconstrução do SQLite (cria nova, copia, troca),
// acrescenta uma coluna com padrão e cria uma tabela nova.
const V2 = {
  ...V1,
  '0002_rebuild_products.sql': `
    CREATE TABLE products_new (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      active INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    INSERT INTO products_new (id, name, price_cents)
      SELECT id, name, price_cents FROM products;
    DROP TABLE products;
    ALTER TABLE products_new RENAME TO products;
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT;`,
};

const opened: Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

function newDatabase(): Database {
  const db = openDatabase(join(makeTempDir(), 'pdv.sqlite'));
  opened.push(db);
  return db;
}

function migrationsDir(files: Record<string, string>): string {
  return writeFiles(join(makeTempDir(), 'migrations'), files);
}

function productTotals(db: Database): { count: number; sum: number } {
  const row = db.prepare('SELECT COUNT(*) AS count, SUM(price_cents) AS sum FROM products').get();
  return { count: Number(row?.count), sum: Number(row?.sum) };
}

describe('migrações versionadas', () => {
  it('aplica em ordem num banco vazio e registra versão, checksum e versão do app', () => {
    const db = newDatabase();
    const migrations = loadMigrations(migrationsDir(V2));
    const fixedNow = new Date('2026-12-18T21:00:00Z');

    expect(applyMigrations(db, migrations, '0.1.0', () => fixedNow)).toEqual([1, 2]);

    const rows = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    expect(rows).toEqual([
      {
        version: 1,
        name: 'products',
        checksum: migrations[0]?.checksum,
        applied_at: '2026-12-18T21:00:00.000Z',
        app_version: '0.1.0',
      },
      {
        version: 2,
        name: 'rebuild_products',
        checksum: migrations[1]?.checksum,
        applied_at: '2026-12-18T21:00:00.000Z',
        app_version: '0.1.0',
      },
    ]);
  });

  it('não reaplica nada ao abrir de novo', () => {
    const db = newDatabase();
    const migrations = loadMigrations(migrationsDir(V2));
    applyMigrations(db, migrations, '0.1.0');
    expect(applyMigrations(db, migrations, '0.1.0')).toEqual([]);
    expect(getMigrationStatus(db, migrations)).toMatchObject({
      current: 2,
      latest: 2,
      pending: [],
    });
  });

  it('atualizar para a versão nova preserva todos os dados', () => {
    const db = newDatabase();
    applyMigrations(db, loadMigrations(migrationsDir(V1)), '0.1.0');
    const insert = db.prepare('INSERT INTO products (name, price_cents) VALUES (?, ?)');
    for (let i = 1; i <= 1000; i += 1) insert.run(`Produto ${String(i)}`, i * 37);
    const before = productTotals(db);

    expect(applyMigrations(db, loadMigrations(migrationsDir(V2)), '0.2.0')).toEqual([2]);

    expect(productTotals(db)).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM products WHERE active = 1').get()).toEqual({
      n: 1000,
    });
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  });

  it('migração que falha no meio é desfeita inteira, sem tocar nos dados', () => {
    const db = newDatabase();
    applyMigrations(db, loadMigrations(migrationsDir(V1)), '0.1.0');
    db.prepare("INSERT INTO products (name, price_cents) VALUES ('Água', 300)").run();
    const broken = {
      ...V1,
      '0002_broken.sql': `
        CREATE TABLE categories (id INTEGER PRIMARY KEY) STRICT;
        UPDATE products SET price_cents = 0;
        INSERT INTO tabela_que_nao_existe VALUES (1);`,
    };

    expect(() => applyMigrations(db, loadMigrations(migrationsDir(broken)), '0.2.0')).toThrow(
      /0002_broken falhou e foi desfeita/,
    );

    expect(getMigrationStatus(db, loadMigrations(migrationsDir(V1))).current).toBe(1);
    expect(productTotals(db)).toEqual({ count: 1, sum: 300 });
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'categories'").get(),
    ).toEqual({ n: 0 });
  });

  it('recusa abrir se uma migração já aplicada foi alterada', () => {
    const db = newDatabase();
    applyMigrations(db, loadMigrations(migrationsDir(V1)), '0.1.0');
    const changed = { '0001_products.sql': `${V1['0001_products.sql']}\n-- alterada` };
    expect(() => getMigrationStatus(db, loadMigrations(migrationsDir(changed)))).toThrow(
      /foi alterada depois de aplicada/,
    );
  });

  it('recusa abrir banco mais novo que o programa', () => {
    const db = newDatabase();
    applyMigrations(db, loadMigrations(migrationsDir(V2)), '0.2.0');
    expect(() => getMigrationStatus(db, loadMigrations(migrationsDir(V1)))).toThrow(
      /mais nova que a deste programa/,
    );
  });

  it.each([
    [{ '0001_a.sql': 'SELECT 1;', '0003_c.sql': 'SELECT 1;' }, /sem buracos/],
    [{ '0002_b.sql': 'SELECT 1;' }, /sem buracos/],
    [{ '0001_a.sql': 'SELECT 1;', '0001_b.sql': 'SELECT 1;' }, /sem buracos/],
    [{ '1_a.sql': 'SELECT 1;' }, /fora do padrão/],
    [{ '0001_Com Espaço.sql': 'SELECT 1;' }, /fora do padrão/],
  ])('recusa arquivos de migração mal numerados ou mal nomeados %j', (files, message) => {
    expect(() => loadMigrations(migrationsDir(files))).toThrow(message);
  });

  it('o checksum ignora CRLF e BOM (o mesmo arquivo vindo do Windows)', () => {
    const lf = 'CREATE TABLE t (id INTEGER) STRICT;\nSELECT 1;\n';
    expect(checksumOf(lf.replace(/\n/g, '\r\n'))).toBe(checksumOf(lf));
    expect(checksumOf(`\uFEFF${lf}`)).toBe(checksumOf(lf));
  });

  it('banco aberto com CRLF continua compatível com o mesmo arquivo em LF', () => {
    const db = newDatabase();
    const crlfDir = migrationsDir({
      '0001_products.sql': V1['0001_products.sql'].replace(/\n/g, '\r\n'),
    });
    applyMigrations(db, loadMigrations(crlfDir), '0.1.0');
    const lfDir = migrationsDir(V1);
    writeFileSync(join(lfDir, 'leia-me.txt'), 'arquivos que não são .sql são ignorados');
    expect(getMigrationStatus(db, loadMigrations(lfDir)).pending).toEqual([]);
  });

  it('as migrações reais do projeto aplicam num banco vazio e o banco fica íntegro', () => {
    const db = newDatabase();
    const migrations = loadMigrations();
    expect(migrations.length).toBeGreaterThan(0);
    expect(applyMigrations(db, migrations, '0.1.0')).toHaveLength(migrations.length);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
