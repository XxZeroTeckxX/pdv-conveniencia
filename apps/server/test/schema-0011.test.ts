// Garantias da migração 0011 no próprio banco: identificador do pedido único no cadastro
// de produto e de combo.
import { describe, expect, it } from 'vitest';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = '2026-12-18T21:00:00.000Z';

describe('migração 0011: identificador do cadastro', () => {
  it('o mesmo identificador não entra duas vezes; vazio pode repetir', () => {
    const { db } = freshAppDatabase();
    const product = db.prepare(
      'INSERT INTO products (name, search_name, price_cents, created_at, updated_at, client_id) ' +
        "VALUES ('Pão', 'pao', 100, ?, ?, ?)",
    );
    const combo = db.prepare(
      'INSERT INTO promotions (type, name, name_key, params, created_at, updated_at, client_id) ' +
        "VALUES ('combo', 'Lanche', ?, '{}', ?, ?, ?)",
    );
    product.run(AT, AT, 'cadastro-0001');
    combo.run('a', AT, AT, 'cadastro-0001');
    expect(() => product.run(AT, AT, 'cadastro-0001')).toThrow(/UNIQUE/);
    expect(() => combo.run('b', AT, AT, 'cadastro-0001')).toThrow(/UNIQUE/);
    expect(() => product.run(AT, AT, 'curto')).toThrow(/CHECK/);
    expect(() => combo.run('b', AT, AT, 'curto')).toThrow(/CHECK/);
    product.run(AT, AT, null);
    product.run(AT, AT, null);
    combo.run('c', AT, AT, null);
    combo.run('d', AT, AT, null);
  });
});
