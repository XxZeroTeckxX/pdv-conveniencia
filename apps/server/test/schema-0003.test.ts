// Garantias da migração 0003 no próprio banco.
import { describe, expect, it } from 'vitest';
import type { Database } from '../src/db/connection.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const NOW = '2026-12-20T12:00:00.000Z';

function insertProduct(db: Database, name = 'Coca-Cola Lata 350ml', price = 600): number {
  const result = db
    .prepare(
      'INSERT INTO products (name, search_name, price_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(name, name.toLowerCase(), price, NOW, NOW);
  return Number(result.lastInsertRowid);
}

function insertCode(
  db: Database,
  productId: number,
  code: string,
  factorMilli = 1000,
  ownPrice: number | null = null,
): void {
  db.prepare(
    "INSERT INTO product_codes (product_id, code, kind, factor_milli, own_price_cents, created_at) VALUES (?, ?, 'barcode', ?, ?, ?)",
  ).run(productId, code, factorMilli, ownPrice, NOW);
}

describe('migração 0003: categorias, produtos, códigos e histórico de preço', () => {
  it('começa com a lista sugerida de categorias, todas ativas', () => {
    const { db } = freshAppDatabase();
    const rows = db.prepare('SELECT name, name_key, active FROM categories ORDER BY id').all();
    expect(rows.map((row) => row.name)).toEqual([
      'Bebidas',
      'Cervejas',
      'Refrigerantes e sucos',
      'Água',
      'Doces e chocolates',
      'Salgadinhos',
      'Padaria e lanches',
      'Cigarros',
      'Mercearia',
      'Higiene e limpeza',
      'Outros',
    ]);
    expect(rows.every((row) => row.active === 1)).toBe(true);
    expect(rows.find((row) => row.name === 'Água')?.name_key).toBe('agua');
  });

  it('categoria e produto não podem ser apagados, só desativados', () => {
    const { db } = freshAppDatabase();
    const productId = insertProduct(db);
    expect(() => db.prepare('DELETE FROM products WHERE id = ?').run(productId)).toThrow(
      /Produto não pode ser apagado/,
    );
    expect(() => {
      db.exec('DELETE FROM categories');
    }).toThrow(/Categoria não pode ser apagada/);
  });

  it('o mesmo código não pode estar em dois produtos, nem em minúsculas', () => {
    const { db } = freshAppDatabase();
    const first = insertProduct(db, 'Coca-Cola Lata 350ml');
    const second = insertProduct(db, 'Guaraná Lata 350ml');
    insertCode(db, first, '7894900011517');
    expect(() => {
      insertCode(db, second, '7894900011517');
    }).toThrow(/UNIQUE/);
    expect(() => {
      insertCode(db, second, 'pao');
    }).toThrow(/CHECK/);
  });

  it('fator em unidades inteiras; preço próprio só para embalagem maior que 1', () => {
    const { db } = freshAppDatabase();
    const productId = insertProduct(db);
    insertCode(db, productId, '17894900011514', 12_000, 6500);
    expect(() => {
      insertCode(db, productId, '7894900011517', 1000, 600);
    }).toThrow(/CHECK/);
    expect(() => {
      insertCode(db, productId, '7894900011517', 1500);
    }).toThrow(/CHECK/);
    expect(() => {
      insertCode(db, productId, '7894900011517', 0);
    }).toThrow(/CHECK/);
  });

  it('preço maior que zero e dentro do limite', () => {
    const { db } = freshAppDatabase();
    expect(() => insertProduct(db, 'Grátis', 0)).toThrow(/CHECK/);
    expect(() => insertProduct(db, 'Caro demais', 10_000_001)).toThrow(/CHECK/);
  });

  it('o histórico de preço não pode ser alterado nem apagado', () => {
    const { db } = freshAppDatabase();
    const productId = insertProduct(db);
    db.prepare(
      "INSERT INTO price_history (product_id, field, old_value, new_value, actor, at) VALUES (?, 'price', 500, 600, 'Ana', ?)",
    ).run(productId, NOW);

    expect(() => {
      db.exec('UPDATE price_history SET new_value = 1');
    }).toThrow(/não pode ser alterado/);
    expect(() => {
      db.exec('DELETE FROM price_history');
    }).toThrow(/não pode ser apagado/);
  });

  it('o código da embalagem vai no histórico só quando é o preço da embalagem', () => {
    const { db } = freshAppDatabase();
    const productId = insertProduct(db);
    const insert = db.prepare(
      'INSERT INTO price_history (product_id, field, code, new_value, actor, at) VALUES (?, ?, ?, 1, ?, ?)',
    );
    insert.run(productId, 'pack_price', '17894900011514', 'Ana', NOW);
    expect(() => insert.run(productId, 'pack_price', null, 'Ana', NOW)).toThrow(/CHECK/);
    expect(() => insert.run(productId, 'price', '17894900011514', 'Ana', NOW)).toThrow(/CHECK/);
  });
});
