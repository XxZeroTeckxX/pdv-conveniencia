// Garantias da migração 0013 no próprio banco: o tipo do acerto só vale na contagem.
import { describe, expect, it } from 'vitest';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = '2026-12-20T15:00:00.000Z';

describe('migração 0013: o que foi cada acerto', () => {
  it('só na contagem, e só os tipos conhecidos', () => {
    const { db } = freshAppDatabase();
    const productId = Number(
      db
        .prepare(
          'INSERT INTO products (name, search_name, price_cents, created_at, updated_at) ' +
            "VALUES ('Pão', 'pao', 100, ?, ?)",
        )
        .run(AT, AT).lastInsertRowid,
    );
    const adjust = db.prepare(
      'INSERT INTO stock_adjustments (product_id, reason, counted_qty_milli, actor, at, kind) ' +
        "VALUES (?, ?, ?, 'Ana', ?, ?)",
    );
    for (const kind of [null, 'opening', 'cost', 'return']) {
      adjust.run(productId, 'inventory', 1000, AT, kind);
    }
    adjust.run(productId, 'loss', null, AT, null);
    expect(() => adjust.run(productId, 'inventory', 1000, AT, 'outro')).toThrow(/CHECK/);
    expect(() => adjust.run(productId, 'loss', null, AT, 'opening')).toThrow(/CHECK/);
  });
});
