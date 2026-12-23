// Garantias da migração 0002 no próprio banco.
import { afterEach, describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.ts';
import { openAppDatabase } from '../src/db/open-app-database.ts';
import { makeTempDir } from './helpers/temp-dir.ts';
import { testConfig } from './helpers/test-config.ts';

const opened: Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) if (db.isOpen) db.close();
});

function freshDatabase(): Database {
  const { db } = openAppDatabase(testConfig(makeTempDir()), '0.4.0');
  opened.push(db);
  return db;
}

const NOW = '2026-12-20T12:00:00.000Z';

function insertUser(db: Database, name = 'Ana', role = 'owner'): number {
  const result = db
    .prepare(
      'INSERT INTO users (name, role, pin_hash, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
    )
    .run(name, role, 'scrypt$hash', NOW, NOW);
  return Number(result.lastInsertRowid);
}

describe('migração 0002: usuários, sessões, auditoria e configurações', () => {
  it('a auditoria não pode ser alterada nem apagada', () => {
    const db = freshDatabase();
    const userId = insertUser(db);
    db.prepare(
      "INSERT INTO audit_log (at, user_id, actor, action, details) VALUES (?, ?, 'Ana', 'login', '{}')",
    ).run(NOW, userId);

    expect(() => {
      db.exec("UPDATE audit_log SET action = 'outra'");
    }).toThrow(/A auditoria não pode ser alterada/);
    expect(() => {
      db.exec('DELETE FROM audit_log');
    }).toThrow(/A auditoria não pode ser apagada/);
    expect(db.prepare('SELECT action FROM audit_log').all()).toEqual([{ action: 'login' }]);
  });

  it('usuário não pode ser apagado, só desativado', () => {
    const db = freshDatabase();
    const userId = insertUser(db);
    expect(() => db.prepare('DELETE FROM users WHERE id = ?').run(userId)).toThrow(
      /não pode ser apagado/,
    );
    db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(userId);
    expect(db.prepare('SELECT active FROM users').get()).toEqual({ active: 0 });
  });

  it('nome de usuário único sem diferenciar maiúsculas; papel e ativo só com valores válidos', () => {
    const db = freshDatabase();
    insertUser(db, 'Ana');
    expect(() => insertUser(db, 'ANA')).toThrow(/UNIQUE/);
    expect(() => insertUser(db, 'Bia', 'gerente')).toThrow(/CHECK/);
    expect(() => insertUser(db, '   ')).toThrow(/CHECK/);
  });

  it('configuração e detalhes da auditoria só aceitam JSON válido', () => {
    const db = freshDatabase();
    expect(() =>
      db
        .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('stockPolicy', 'block', NOW),
    ).toThrow(/CHECK/);
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      'stockPolicy',
      '"block"',
      NOW,
    );
    expect(() =>
      db
        .prepare("INSERT INTO audit_log (at, actor, action, details) VALUES (?, 'x', 'y', ?)")
        .run(NOW, '{quebrado'),
    ).toThrow(/CHECK/);
  });
});
