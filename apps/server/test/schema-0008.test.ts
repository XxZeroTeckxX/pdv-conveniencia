// Garantias da migração 0008 no próprio banco.
import { describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = '2026-12-18T21:00:00.000Z';

function setup(db: Database): { productId: number; promotionId: number; sessionId: number } {
  const productId = Number(
    db
      .prepare(
        "INSERT INTO products (name, search_name, price_cents, created_at, updated_at) VALUES ('Água', 'agua', 300, ?, ?)",
      )
      .run(AT, AT).lastInsertRowid,
  );
  const promotionId = Number(
    db
      .prepare(
        "INSERT INTO promotions (type, name, name_key, params, created_at, updated_at) VALUES ('combo', 'Duas águas', 'duas aguas', '{\"priceCents\":500}', ?, ?)",
      )
      .run(AT, AT).lastInsertRowid,
  );
  const sessionId = Number(
    db
      .prepare(
        "INSERT INTO cash_sessions (business_date, status, opened_at, opened_by, opening_float_cents) VALUES ('2026-12-18', 'open', ?, 'Ana', 0)",
      )
      .run(AT).lastInsertRowid,
  );
  return { productId, promotionId, sessionId };
}

function sale(
  db: Database,
  sessionId: number,
  productId: number,
  clientId: string,
): { saleId: number; itemId: number } {
  const saleId = Number(
    db
      .prepare(
        'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, gross_cents, discount_cents, total_cents, cost_cents, change_cents, actor, at) ' +
          "VALUES (?, ?, ?, '2026-12-18', 600, 100, 500, 200, 0, 'Ana', ?)",
      )
      .run(clientId, 'a'.repeat(64), sessionId, AT).lastInsertRowid,
  );
  const itemId = Number(
    db
      .prepare(
        'INSERT INTO sale_items (sale_id, line_no, product_id, code, factor_milli, packs, qty_milli, description, unit_price_cents, gross_cents, discount_cents, net_cents, cost_cents) ' +
          "VALUES (?, 1, ?, NULL, 1000, 2, 2000, 'Água', 300, 600, 100, 500, 200)",
      )
      .run(saleId, productId).lastInsertRowid,
  );
  return { saleId, itemId };
}

describe('migração 0008: ofertas', () => {
  it('oferta: nome único sem acento, parâmetros em JSON, não se apaga', () => {
    const { db } = freshAppDatabase();
    setup(db);
    expect(() =>
      db
        .prepare(
          "INSERT INTO promotions (type, name, name_key, params, created_at, updated_at) VALUES ('combo', 'Duas Águas', 'duas aguas', '{}', ?, ?)",
        )
        .run(AT, AT),
    ).toThrow(/UNIQUE/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO promotions (type, name, name_key, params, created_at, updated_at) VALUES ('leve3', 'X', 'x', '{}', ?, ?)",
        )
        .run(AT, AT),
    ).toThrow(/CHECK/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO promotions (type, name, name_key, params, created_at, updated_at) VALUES ('combo', 'Y', 'y', 'não é json', ?, ?)",
        )
        .run(AT, AT),
    ).toThrow(/CHECK/);
    expect(() => {
      db.exec('DELETE FROM promotions');
    }).toThrow(/desative/);
  });

  it('grupo em unidades inteiras; produto do grupo existe', () => {
    const { db } = freshAppDatabase();
    const { productId, promotionId } = setup(db);
    const group = db.prepare(
      'INSERT INTO promotion_groups (promotion_id, position, qty_milli) VALUES (?, ?, ?)',
    );
    expect(() => group.run(promotionId, 1, 1500)).toThrow(/CHECK/);
    const groupId = Number(group.run(promotionId, 1, 2000).lastInsertRowid);
    expect(() => group.run(promotionId, 1, 1000)).toThrow(/UNIQUE/);
    const product = db.prepare(
      'INSERT INTO promotion_group_products (group_id, product_id) VALUES (?, ?)',
    );
    product.run(groupId, productId);
    expect(() => product.run(groupId, productId)).toThrow(/UNIQUE|PRIMARY/);
    expect(() => product.run(groupId, 999)).toThrow(/FOREIGN KEY/);
  });

  it('oferta aplicada: só junto com a última venda e com os itens dela; imutável', () => {
    const { db } = freshAppDatabase();
    const { productId, promotionId, sessionId } = setup(db);
    const first = sale(db, sessionId, productId, 'venda-0001');
    const applied = db.prepare(
      "INSERT INTO sale_promotions (sale_id, promotion_id, name, times, discount_cents) VALUES (?, ?, 'Duas águas', 1, 100)",
    );
    const firstPromotion = Number(applied.run(first.saleId, promotionId).lastInsertRowid);
    const item = db.prepare(
      'INSERT INTO sale_promotion_items (sale_promotion_id, sale_item_id, qty_milli, discount_cents) VALUES (?, ?, 2000, 100)',
    );
    item.run(firstPromotion, first.itemId);
    const second = sale(db, sessionId, productId, 'venda-0002');
    expect(() => applied.run(first.saleId, promotionId)).toThrow(/junto com a venda/);
    const secondPromotion = Number(applied.run(second.saleId, promotionId).lastInsertRowid);
    expect(() => item.run(secondPromotion, first.itemId)).toThrow(/mesma venda/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO sale_promotions (sale_id, promotion_id, name, times, discount_cents) VALUES (?, ?, 'X', 1, 0)",
        )
        .run(second.saleId, promotionId),
    ).toThrow(/CHECK/);
    for (const [sql, message] of [
      ['UPDATE sale_promotions SET times = 2', /não pode ser alterada/],
      ['DELETE FROM sale_promotions', /não pode ser apagada/],
      ['UPDATE sale_promotion_items SET discount_cents = 0', /não pode ser alterado/],
      ['DELETE FROM sale_promotion_items', /não pode ser apagado/],
    ] as const) {
      expect(() => {
        db.exec(sql);
      }, sql).toThrow(message);
    }
  });
});
