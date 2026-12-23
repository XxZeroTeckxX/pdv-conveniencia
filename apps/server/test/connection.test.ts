import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { inTransaction, openDatabase } from '../src/db/connection.ts';
import { makeTempDir } from './helpers/temp-dir.ts';

describe('conexão com o SQLite', () => {
  it('liga WAL, synchronous=FULL, chaves estrangeiras e espera por bloqueio', () => {
    const db = openDatabase(join(makeTempDir(), 'pdv.sqlite'));
    try {
      expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
      expect(db.prepare('PRAGMA synchronous').get()).toEqual({ synchronous: 2 });
      expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
      expect(db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    } finally {
      db.close();
    }
  });

  it('banco que não aceita gravar: não abre calado, só para leitura', () => {
    const file = join(makeTempDir(), 'pdv.sqlite');
    openDatabase(file).close();
    chmodSync(file, 0o444);
    try {
      expect(() => openDatabase(file)).toThrow(
        expect.objectContaining({
          code: 'DB_NOT_WRITABLE',
          message: expect.stringContaining('outro programa está usando o arquivo') as string,
        }),
      );
    } finally {
      chmodSync(file, 0o666);
    }
    // Solto enquanto espera (o antivírus acabou): abre.
    chmodSync(file, 0o444);
    const release = new Worker(
      "setTimeout(() => require('node:fs').chmodSync(require('node:worker_threads').workerData, 0o666), 250)",
      { eval: true, workerData: file },
    );
    const db = openDatabase(file);
    expect(() => {
      db.exec('CREATE TABLE t (n INTEGER) STRICT');
    }).not.toThrow();
    db.close();
    release.unref();
  });

  it('transação com erro não grava nada', () => {
    const db = openDatabase(join(makeTempDir(), 'pdv.sqlite'));
    try {
      db.exec('CREATE TABLE t (n INTEGER NOT NULL) STRICT');
      expect(() => {
        inTransaction(db, () => {
          db.exec('INSERT INTO t VALUES (1)');
          db.exec('INSERT INTO t VALUES (NULL)');
        });
      }).toThrow();
      expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 0 });
      expect(db.isTransaction).toBe(false);
    } finally {
      db.close();
    }
  });

  it('transação dentro de transação: o erro interno desfaz só a parte de dentro', () => {
    const db = openDatabase(join(makeTempDir(), 'pdv.sqlite'));
    try {
      db.exec('CREATE TABLE t (n INTEGER NOT NULL) STRICT');
      inTransaction(db, () => {
        db.exec('INSERT INTO t VALUES (1)');
        expect(() => {
          inTransaction(db, () => {
            db.exec('INSERT INTO t VALUES (2)');
            db.exec('INSERT INTO t VALUES (NULL)');
          });
        }).toThrow();
        inTransaction(db, () => {
          db.exec('INSERT INTO t VALUES (3)');
        });
      });
      expect(db.prepare('SELECT n FROM t ORDER BY n').all()).toEqual([{ n: 1 }, { n: 3 }]);
      expect(db.isTransaction).toBe(false);

      expect(() => {
        inTransaction(db, () => {
          inTransaction(db, () => {
            db.exec('INSERT INTO t VALUES (4)');
          });
          throw new Error('falha depois da parte interna');
        });
      }).toThrow('falha depois');
      expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 2 });
      expect(db.isTransaction).toBe(false);
    } finally {
      db.close();
    }
  });

  it('tabela STRICT recusa dinheiro com fração de centavo', () => {
    const db = openDatabase(join(makeTempDir(), 'pdv.sqlite'));
    try {
      db.exec('CREATE TABLE price (cents INTEGER NOT NULL) STRICT');
      expect(() => db.prepare('INSERT INTO price VALUES (?)').run(12.9)).toThrow();
    } finally {
      db.close();
    }
  });
});
