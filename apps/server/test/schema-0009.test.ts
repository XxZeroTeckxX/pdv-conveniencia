// Garantias da migração 0009 no próprio banco: identificador do
// pedido único na devolução, na sangria e suprimento e na baixa de estoque.
import { describe, expect, it } from 'vitest';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = '2026-12-18T21:00:00.000Z';
const HASH = 'a'.repeat(64);

describe('migração 0009: identificador do pedido', () => {
  it('o mesmo identificador não entra duas vezes; vazio pode repetir', () => {
    const { db } = freshAppDatabase();
    const productId = Number(
      db
        .prepare(
          "INSERT INTO products (name, search_name, price_cents, created_at, updated_at) VALUES ('Água', 'agua', 300, ?, ?)",
        )
        .run(AT, AT).lastInsertRowid,
    );
    const adjustment = db.prepare(
      "INSERT INTO stock_adjustments (product_id, reason, actor, at, client_id, request_hash) VALUES (?, 'loss', 'Ana', ?, ?, ?)",
    );
    adjustment.run(productId, AT, 'pedido-0001', HASH);
    expect(() => adjustment.run(productId, AT, 'pedido-0001', HASH)).toThrow(/UNIQUE/);
    adjustment.run(productId, AT, null, null);
    adjustment.run(productId, AT, null, null);
    expect(() => adjustment.run(productId, AT, 'curto', HASH)).toThrow(/CHECK/);

    const sessionId = Number(
      db
        .prepare(
          "INSERT INTO cash_sessions (business_date, status, opened_at, opened_by, opening_float_cents) VALUES ('2026-12-18', 'open', ?, 'Ana', 0)",
        )
        .run(AT).lastInsertRowid,
    );
    const movement = db.prepare(
      "INSERT INTO cash_movements (cash_session_id, type, amount_cents, reason, actor, at, client_id, request_hash) VALUES (?, 'supply', 1000, 'Troco', 'Ana', ?, ?, ?)",
    );
    const id = Number(movement.run(sessionId, AT, 'pedido-0002', HASH).lastInsertRowid);
    expect(() => movement.run(sessionId, AT, 'pedido-0002', HASH)).toThrow(/UNIQUE/);
    // Desfazer continua valendo; trocar o identificador, não.
    expect(() => {
      db.prepare("UPDATE cash_movements SET client_id = 'pedido-9999' WHERE id = ?").run(id);
    }).toThrow(/só desfeito/);
    db.prepare("UPDATE cash_movements SET reversed_at = ?, reversed_by = 'Ana' WHERE id = ?").run(
      AT,
      id,
    );
  });
});
