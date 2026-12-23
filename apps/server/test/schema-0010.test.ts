// Garantias da migração 0010 no próprio banco: identificador do pedido único na
// entrada de mercadoria, que não muda depois.
import { describe, expect, it } from 'vitest';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = '2026-12-18T21:00:00.000Z';
const HASH = 'a'.repeat(64);

describe('migração 0010: identificador da entrada', () => {
  it('o mesmo identificador não entra duas vezes; vazio pode repetir', () => {
    const { db } = freshAppDatabase();
    const entry = db.prepare(
      "INSERT INTO stock_entries (note, actor, at, client_id, request_hash) VALUES (NULL, 'Ana', ?, ?, ?)",
    );
    const id = Number(entry.run(AT, 'pedido-0001', HASH).lastInsertRowid);
    expect(() => entry.run(AT, 'pedido-0001', HASH)).toThrow(/UNIQUE/);
    entry.run(AT, null, null);
    entry.run(AT, null, null);
    expect(() => entry.run(AT, 'curto', HASH)).toThrow(/CHECK/);
    expect(() => entry.run(AT, 'pedido-0002', 'abc')).toThrow(/CHECK/);

    // Desfazer continua valendo, uma vez; trocar o identificador ou a observação, não.
    for (const change of ["client_id = 'pedido-9999'", 'request_hash = NULL', "note = 'x'"]) {
      expect(() => {
        db.prepare(`UPDATE stock_entries SET ${change}, reversed_at = ? WHERE id = ?`).run(AT, id);
      }, change).toThrow(/só desfeita uma vez/);
    }
    const undo = db.prepare(
      "UPDATE stock_entries SET reversed_at = ?, reversed_by = 'Ana' WHERE id = ?",
    );
    undo.run(AT, id);
    expect(() => undo.run(AT, id)).toThrow(/só desfeita uma vez/);
  });
});
