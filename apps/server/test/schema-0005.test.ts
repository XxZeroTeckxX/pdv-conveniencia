// Garantias da migração 0005 no próprio banco.
import { describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = '2026-12-18T21:00:00.000Z';

function openSession(db: Database, businessDate: string): number {
  return Number(
    db
      .prepare(
        "INSERT INTO cash_sessions (business_date, status, opened_at, opened_by, opening_float_cents) VALUES (?, 'open', ?, 'Ana', 10000)",
      )
      .run(businessDate, AT).lastInsertRowid,
  );
}

function close(db: Database, id: number): void {
  db.prepare(
    `UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by = 'Ana',
       cash_count = '{"notes":{"5000":2},"coinsCents":0}', counted_cash_cents = 10000,
       expected_cash_cents = 10000, left_in_drawer_cents = 10000, pix_total_cents = 0,
       debit_total_cents = 0, credit_total_cents = 0
     WHERE id = ?`,
  ).run(AT, id);
}

function reopen(db: Database, id: number, increment = 1): void {
  db.prepare(
    `UPDATE cash_sessions SET status = 'open', reopen_count = reopen_count + ?, closed_at = NULL,
       closed_by_user_id = NULL, closed_by = NULL, cash_count = NULL, counted_cash_cents = NULL,
       expected_cash_cents = NULL, left_in_drawer_cents = NULL, pix_total_cents = NULL,
       debit_total_cents = NULL, credit_total_cents = NULL, pix_checked_cents = NULL,
       debit_checked_cents = NULL, credit_checked_cents = NULL, note = NULL
     WHERE id = ?`,
  ).run(increment, id);
}

function addMovement(db: Database, sessionId: number, type = 'withdrawal', amount = 500): number {
  return Number(
    db
      .prepare(
        "INSERT INTO cash_movements (cash_session_id, type, amount_cents, reason, actor, at) VALUES (?, ?, ?, 'Depósito', 'Ana', ?)",
      )
      .run(sessionId, type, amount, AT).lastInsertRowid,
  );
}

describe('migração 0005: caixa', () => {
  it('um só caixa aberto, garantido pelo banco', () => {
    const { db } = freshAppDatabase();
    openSession(db, '2026-12-18');
    expect(() => openSession(db, '2026-12-19')).toThrow(/UNIQUE/);
  });

  it('uma só sessão por data do caixa', () => {
    const { db } = freshAppDatabase();
    close(db, openSession(db, '2026-12-18'));
    expect(() => openSession(db, '2026-12-18')).toThrow(/UNIQUE/);
    expect(() => openSession(db, '2026-12-19')).not.toThrow();
  });

  it('recusa data do caixa que não existe e fundo negativo', () => {
    const { db } = freshAppDatabase();
    expect(() => openSession(db, '2026-02-30')).toThrow(/CHECK/);
    expect(() => openSession(db, '18/12/2026')).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO cash_sessions (business_date, status, opened_at, opened_by, opening_float_cents) VALUES ('2026-12-18', 'open', ?, 'Ana', -1)",
        )
        .run(AT),
    ).toThrow(/CHECK/);
  });

  it('caixa aberto não tem fechamento; fechado precisa de todo o fechamento', () => {
    const { db } = freshAppDatabase();
    const id = openSession(db, '2026-12-18');
    expect(() => {
      db.prepare("UPDATE cash_sessions SET status = 'closed', closed_at = ? WHERE id = ?").run(
        AT,
        id,
      );
    }).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO cash_sessions (business_date, status, opened_at, opened_by, opening_float_cents, note) VALUES ('2026-12-19', 'closed', ?, 'Ana', 0, 'x')",
        )
        .run(AT),
    ).toThrow(/CHECK/);
  });

  it('o que fica na gaveta não passa do contado', () => {
    const { db } = freshAppDatabase();
    const id = openSession(db, '2026-12-18');
    expect(() => {
      db.prepare(
        `UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by = 'Ana',
           cash_count = '{}', counted_cash_cents = 100, expected_cash_cents = 100,
           left_in_drawer_cents = 101, pix_total_cents = 0, debit_total_cents = 0,
           credit_total_cents = 0 WHERE id = ?`,
      ).run(AT, id);
    }).toThrow(/CHECK/);
  });

  // Desde a 0014, o troco inicial se corrige com o caixa aberto (schema-0014.test.ts).
  it('o caixa só fecha ou reabre: a abertura não muda e nada é apagado', () => {
    const { db } = freshAppDatabase();
    const id = openSession(db, '2026-12-18');
    for (const sql of [
      "UPDATE cash_sessions SET business_date = '2026-12-19'",
      "UPDATE cash_sessions SET opened_by = 'Bia'",
      'UPDATE cash_sessions SET reopen_count = 1',
    ]) {
      expect(() => {
        db.exec(sql);
      }, sql).toThrow(/só pode ser fechado, reaberto/);
    }
    close(db, id);
    expect(() => {
      db.exec('UPDATE cash_sessions SET counted_cash_cents = 0');
    }).toThrow(/só pode ser fechado, reaberto/);
    expect(() => {
      reopen(db, id, 0);
    }).toThrow(/só pode ser fechado, reaberto/);
    reopen(db, id);
    close(db, id);
    reopen(db, id);
    const row = db.prepare('SELECT status, reopen_count FROM cash_sessions').get();
    expect(row).toEqual({ status: 'open', reopen_count: 2 });
    expect(() => {
      db.exec('DELETE FROM cash_sessions');
    }).toThrow(/não pode ser apagado/);
  });

  it('não reabre se outro caixa já está aberto', () => {
    const { db } = freshAppDatabase();
    const first = openSession(db, '2026-12-18');
    close(db, first);
    openSession(db, '2026-12-19');
    expect(() => {
      reopen(db, first);
    }).toThrow(/UNIQUE/);
  });

  it('sangria e suprimento só entram com o caixa aberto, com valor e motivo', () => {
    const { db } = freshAppDatabase();
    const id = openSession(db, '2026-12-18');
    addMovement(db, id, 'withdrawal');
    addMovement(db, id, 'supply');
    expect(() => addMovement(db, id, 'refund')).toThrow(/CHECK/);
    expect(() => addMovement(db, id, 'withdrawal', 0)).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO cash_movements (cash_session_id, type, amount_cents, reason, actor, at) VALUES (?, 'supply', 100, '', 'Ana', ?)",
        )
        .run(id, AT),
    ).toThrow(/CHECK/);
    close(db, id);
    expect(() => addMovement(db, id)).toThrow(/não está aberto/);
  });

  it('lançamento só é desfeito uma vez, com o caixa aberto; nunca alterado nem apagado', () => {
    const { db } = freshAppDatabase();
    const id = openSession(db, '2026-12-18');
    const first = addMovement(db, id);
    const second = addMovement(db, id);
    const undo = db.prepare(
      "UPDATE cash_movements SET reversed_at = ?, reversed_by = 'Ana' WHERE id = ?",
    );
    undo.run(AT, first);
    expect(() => undo.run(AT, first)).toThrow(/só desfeito uma vez/);
    expect(() => {
      db.prepare('UPDATE cash_movements SET amount_cents = 1 WHERE id = ?').run(second);
    }).toThrow(/não pode ser alterado/);
    expect(() => {
      db.exec('DELETE FROM cash_movements');
    }).toThrow(/não pode ser apagado/);
    close(db, id);
    expect(() => undo.run(AT, second)).toThrow(/com o caixa aberto/);
  });
});
