// A migração 0012 refaz a tabela dos caixas: ela sai igual, com quem aponta para
// ela no lugar, só sem os três CHECK que não deixavam a conferência ser negativa.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/connection.ts';
import { applyMigrations, loadMigrations, type Migration } from '../src/db/migrations.ts';
import { makeTempDir } from './helpers/temp-dir.ts';

const AT = '2026-12-18T21:00:00.000Z';
const migrations = loadMigrations();

/** O texto de um objeto do banco, sem os comentários e sem os espaços. */
function sqlOf(migration: Migration | undefined, start: string, end: string): string {
  const text = (migration?.sql ?? '').replace(/--.*$/gm, '');
  const from = text.indexOf(start);
  expect(from, start).toBeGreaterThanOrEqual(0);
  return text.slice(from, text.indexOf(end, from) + end.length).replace(/\s+/g, '');
}

describe('migração 0012: a tabela dos caixas refeita', () => {
  it('é a da 0005, só sem os três CHECK da conferência', () => {
    const [before, after] = [migrations[4], migrations[11]];
    const table = sqlOf(before, 'CREATE TABLE cash_sessions (', ') STRICT;').replace(
      /(pix|debit|credit)_checked_centsINTEGERCHECK\(\1_checked_centsISNULLOR\1_checked_cents>=0\)/g,
      '$1_checked_centsINTEGER',
    );
    expect(sqlOf(after, 'CREATE TABLE cash_sessions (', ') STRICT;')).toBe(table);
    for (const [start, end] of [
      ['CREATE UNIQUE INDEX cash_sessions_one_open', ';'],
      ['CREATE TRIGGER cash_sessions_only_close_or_reopen', 'END;'],
      ['CREATE TRIGGER cash_sessions_no_delete', 'END;'],
    ] as const) {
      expect(sqlOf(after, start, end), start).toBe(sqlOf(before, start, end));
    }
  });

  it('com caixa, venda e retirada gravados: nada se perde, e as chaves continuam valendo', () => {
    const db = openDatabase(join(makeTempDir(), 'pdv.sqlite'));
    try {
      applyMigrations(db, migrations.slice(0, 11), '1.2.0');
      const session = db.prepare(
        'INSERT INTO cash_sessions (business_date, status, opened_at, opened_by, ' +
          "opening_float_cents) VALUES (?, 'open', ?, 'Ana', 10000)",
      );
      const close = db.prepare(
        "UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by = 'Ana', " +
          "cash_count = '{}', counted_cash_cents = 10000, expected_cash_cents = 10000, " +
          'left_in_drawer_cents = 10000, pix_total_cents = 0, debit_total_cents = 0, ' +
          'credit_total_cents = 0, pix_checked_cents = ? WHERE id = ?',
      );
      const movement = db.prepare(
        'INSERT INTO cash_movements (cash_session_id, type, amount_cents, reason, actor, at) ' +
          "VALUES (?, 'supply', 500, 'Troco', 'Ana', ?)",
      );
      for (const [id, date] of ['2026-12-16', '2026-12-17', '2026-12-18'].entries()) {
        session.run(date, AT);
        movement.run(id + 1, AT);
        if (id < 2) close.run(AT, 0, id + 1);
      }
      // Antes, o banco recusava o negativo.
      expect(() => close.run(AT, -500, 3)).toThrow(/CHECK/);
      const rows = () => db.prepare('SELECT * FROM cash_sessions ORDER BY id').all();
      const before = rows();
      expect(before).toHaveLength(3);

      expect(applyMigrations(db, migrations.slice(0, 12), '1.2.1')).toEqual([12]);
      expect(rows()).toEqual(before);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(
        db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cash_sessions_copy'").get(),
      ).toBeUndefined();

      // As chaves voltam a ser conferidas na hora, e os gatilhos continuam lá.
      expect(() => movement.run(9, AT)).toThrow(/não está aberto|FOREIGN KEY/);
      expect(() => {
        db.exec('DELETE FROM cash_sessions');
      }).toThrow(/não pode ser apagado/);
      movement.run(3, AT);
      close.run(AT, -500, 3);
      expect(rows().at(-1)).toMatchObject({ status: 'closed', pix_checked_cents: -500 });
      expect(() => session.run('2026-12-18', AT)).toThrow(/UNIQUE/);
    } finally {
      db.close();
    }
  });
});
