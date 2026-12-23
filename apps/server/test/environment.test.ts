import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { addDays, storeDate } from '@pdv/domain';
import { afterEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.ts';
import { readDatabaseEnvironment } from '../src/db/environment.ts';
import { openAppDatabase } from '../src/db/open-app-database.ts';
import { runDevelopmentSeed } from '../src/db/seed.ts';
import { searchProducts } from '../src/products/search.ts';
import { stockAlertCounts, stockList } from '../src/stock/overview.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';
import { testConfig } from './helpers/test-config.ts';

const opened: Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

function open(...args: Parameters<typeof openAppDatabase>) {
  const result = openAppDatabase(...args);
  opened.push(result.db);
  return result;
}

describe('abertura do banco do servidor', () => {
  it('cria a pasta de dados, aplica as migrações e grava o ambiente', () => {
    const dataDir = join(makeTempDir(), 'dados');
    const { db, schemaVersion, appliedMigrations } = open(testConfig(dataDir), '0.1.0');
    expect(existsSync(join(dataDir, 'db', 'pdv.sqlite'))).toBe(true);
    expect(appliedMigrations.length).toBe(schemaVersion);
    expect(readDatabaseEnvironment(db)).toBe('test');
    const meta = db.prepare("SELECT value FROM meta WHERE key = 'installation_id'").get();
    expect(String(meta?.value)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('reabre no mesmo ambiente sem reaplicar nada', () => {
    const dataDir = makeTempDir();
    open(testConfig(dataDir), '0.1.0').db.close();
    opened.pop();
    expect(open(testConfig(dataDir), '0.1.0').appliedMigrations).toEqual([]);
  });
});

describe('guarda de ambiente', () => {
  it('recusa abrir como DEV um banco criado em produção', () => {
    const dataDir = makeTempDir();
    open(testConfig(dataDir, 'production'), '0.1.0').db.close();
    opened.pop();
    expect(() => open(testConfig(dataDir, 'development'), '0.1.0')).toThrow(
      /criado no ambiente de produção e não pode ser aberto no ambiente de desenvolvimento/,
    );
  });

  it('não migra um banco de outro ambiente antes de recusá-lo', () => {
    const dataDir = makeTempDir();
    const v1 = writeFiles(join(makeTempDir(), 'v1'), {
      '0001_init.sql': 'CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;',
    });
    const v2 = writeFiles(join(makeTempDir(), 'v2'), {
      '0001_init.sql': 'CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;',
      '0002_extra.sql': 'CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT;',
    });
    open(testConfig(dataDir, 'production'), '0.1.0', v1).db.close();
    opened.pop();

    expect(() => open(testConfig(dataDir, 'development'), '0.2.0', v2)).toThrow(/produção/);

    const reopened = open(testConfig(dataDir, 'production'), '0.1.0', v1).db;
    expect(
      reopened.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'extra'").get(),
    ).toEqual({ n: 0 });
  });

  it('o ambiente gravado não pode ser alterado nem apagado', () => {
    const { db } = open(testConfig(makeTempDir(), 'production'), '0.1.0');
    expect(() => {
      db.exec("UPDATE meta SET value = 'development' WHERE key = 'environment'");
    }).toThrow(/não pode ser alterado/);
    expect(() => {
      db.exec("DELETE FROM meta WHERE key = 'environment'");
    }).toThrow(/não pode ser apagado/);
    expect(readDatabaseEnvironment(db)).toBe('production');
  });
});

describe('dados de exemplo só em DEV', () => {
  it('roda os semeadores em banco e configuração de desenvolvimento', () => {
    const config = testConfig(makeTempDir(), 'development');
    const { db } = open(config, '0.1.0');
    db.exec('CREATE TABLE exemplo (n INTEGER NOT NULL) STRICT');
    const seeded = runDevelopmentSeed(db, config, [
      (database) => {
        database.exec('INSERT INTO exemplo VALUES (42)');
      },
    ]);
    expect(seeded).toBe(1);
    expect(db.prepare('SELECT n FROM exemplo').get()).toEqual({ n: 42 });
  });

  it('os semeadores do DEV criam os produtos de exemplo uma vez só', () => {
    const config = testConfig(makeTempDir(), 'development');
    const { db } = open(config, '0.5.0');
    runDevelopmentSeed(db, config);
    const all = searchProducts(db, { status: 'all', limit: 200 });
    expect(all.total).toBe(33);
    expect(searchProducts(db, { status: 'inactive' }).total).toBe(1);
    expect(searchProducts(db, { q: 'bombom' }).products[0]).toMatchObject({
      refCost: 8333,
      codes: [{ factorMilli: 1000 }, { factorMilli: 24_000 }],
    });
    expect(searchProducts(db, { q: 'PAO' }).products[0]?.name).toBe('Pão Francês');
    // Códigos de barras só da faixa interna da loja (200–299), nenhum produto real.
    const barcodes = all.products.flatMap((p) => p.codes).filter((c) => c.kind === 'barcode');
    expect(barcodes.length).toBeGreaterThan(30);
    expect(barcodes.every((c) => /^2\d{12}$/.test(c.code))).toBe(true);

    runDevelopmentSeed(db, config);
    expect(searchProducts(db, { status: 'all' }).total).toBe(33);
  });

  it('e o estoque de exemplo, com um caso de cada alerta, uma vez só', () => {
    const config = testConfig(makeTempDir(), 'development');
    const { db } = open(config, '0.6.0');
    runDevelopmentSeed(db, config);
    const now = new Date();
    expect(stockAlertCounts(db, now)).toEqual({
      expired: 1,
      expiring: 1,
      below_min: 1,
      negative: 1,
    });
    expect(stockList(db, { alert: 'expired' }, now).items.map((item) => item.name)).toEqual([
      'Leite Integral 1L',
    ]);
    expect(stockList(db, { alert: 'negative' }, now).items.map((item) => item.name)).toEqual([
      'Gelo 5kg',
    ]);
    const entries = Number(db.prepare('SELECT COUNT(*) AS n FROM stock_entries').get()?.n);
    expect(entries).toBe(5);
    runDevelopmentSeed(db, config);
    expect(Number(db.prepare('SELECT COUNT(*) AS n FROM stock_entries').get()?.n)).toBe(5);
  });

  it('e as vendas de exemplo: o caixa de ontem, fechado, uma vez só', () => {
    const config = testConfig(makeTempDir(), 'development');
    const { db } = open(config, '0.8.0');
    const now = new Date();
    runDevelopmentSeed(db, config);
    const sessions = db
      .prepare(
        'SELECT business_date, status, expected_cash_cents, counted_cash_cents FROM cash_sessions',
      )
      .all() as {
      business_date: string;
      status: string;
      expected_cash_cents: number;
      counted_cash_cents: number;
    }[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      business_date: addDays(storeDate(now), -1),
      status: 'closed',
    });
    expect(sessions[0]?.counted_cash_cents).toBe(sessions[0]?.expected_cash_cents);
    const methods = db
      .prepare('SELECT DISTINCT method FROM sale_payments ORDER BY method')
      .all() as { method: string }[];
    expect(methods.map((row) => row.method)).toEqual(['cash', 'credit', 'debit', 'pix']);
    expect(Number(db.prepare('SELECT COUNT(*) AS n FROM sales').get()?.n)).toBe(5);
    // Toda baixa de venda pertence a um item vendido (o negativo do gelo inclusive).
    expect(
      Number(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM stock_movements WHERE type = 'sale' AND sale_item_id IS NULL",
          )
          .get()?.n,
      ),
    ).toBe(0);
    runDevelopmentSeed(db, config);
    expect(Number(db.prepare('SELECT COUNT(*) AS n FROM sales').get()?.n)).toBe(5);
  });

  it('recusa em produção', () => {
    const config = testConfig(makeTempDir(), 'production');
    const { db } = open(config, '0.1.0');
    expect(() => runDevelopmentSeed(db, config, [])).toThrow(/só no ambiente de desenvolvimento/);
  });

  it('recusa em DEV com seed desligado', () => {
    const config = testConfig(makeTempDir(), 'development', { allowSeed: false });
    const { db } = open(config, '0.1.0');
    expect(() => runDevelopmentSeed(db, config, [])).toThrow(/só no ambiente de desenvolvimento/);
  });

  it('recusa configuração de DEV apontada para um banco de produção', () => {
    const dataDir = makeTempDir();
    const { db } = open(testConfig(dataDir, 'production'), '0.1.0');
    const seeder = (): void => {
      throw new Error('o semeador não podia ter rodado');
    };
    expect(() => runDevelopmentSeed(db, testConfig(dataDir, 'development'), [seeder])).toThrow(
      /só em banco de desenvolvimento \(este banco: produção\)/,
    );
  });
});
