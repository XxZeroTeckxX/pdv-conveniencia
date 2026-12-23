// Metas P3 (busca por nome no servidor, 30 ms) e P4 (consulta por código, 10 ms),
// com 10 mil produtos, medidas pela API de verdade (com login), no p95.
import { performance } from 'node:perf_hooks';
import { isValidGtin, searchKey } from '@pdv/domain';
import { describe, expect, it } from 'vitest';
import { inTransaction } from '../src/db/connection.ts';
import { addUser, loginAs, startAuthApp, withSession } from './helpers/auth-app.ts';

const PRODUCTS = 10_000;
const P3_SERVER_LIMIT_MS = 30;
const P4_LIMIT_MS = 10;

const BRANDS = [
  'Coca-Cola',
  'Guaraná',
  'Fanta',
  'Nestlé',
  'Lacta',
  'Elma Chips',
  'Ypê',
  'União',
  'Itaipava',
  'Skol',
  'Pão de Açúcar',
  'Italac',
  'Sadia',
  'Bauducco',
  'Piracanjuba',
];
const KINDS = [
  'Refrigerante',
  'Chocolate',
  'Biscoito',
  'Salgadinho',
  'Cerveja',
  'Água',
  'Suco',
  'Leite',
  'Café',
  'Açúcar',
  'Sabão',
  'Detergente',
  'Bala',
  'Pão',
  'Queijo',
];
const SIZES = [
  '350ml',
  '2L',
  '600ml',
  '90g',
  '1kg',
  '500g',
  '200ml',
  'Lata',
  'Long Neck',
  'Pacote',
];

function barcode(sequence: number): string {
  const base = `2${String(sequence).padStart(11, '0')}`;
  for (let digit = 0; digit <= 9; digit += 1) {
    if (isValidGtin(`${base}${String(digit)}`)) return `${base}${String(digit)}`;
  }
  throw new Error('sem verificador');
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

describe('desempenho do catálogo com 10 mil produtos (P3 e P4)', () => {
  it('busca por nome e consulta por código pela API dentro das metas', async () => {
    const ctx = await startAuthApp();
    const db = ctx.database.current;
    const categories = (db.prepare('SELECT id FROM categories').all() as { id: number }[]).map(
      (row) => row.id,
    );
    const at = '2026-12-20T12:00:00.000Z';
    const insertProduct = db.prepare(
      'INSERT INTO products (name, search_name, category_id, price_cents, ref_cost, created_at, updated_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const insertCode = db.prepare(
      'INSERT INTO product_codes (product_id, code, kind, factor_milli, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    const codes: string[] = [];
    let sequence = 0;
    inTransaction(db, () => {
      for (let i = 0; i < PRODUCTS; i += 1) {
        const name =
          `${KINDS[i % KINDS.length] ?? ''} ${BRANDS[Math.floor(i / KINDS.length) % BRANDS.length] ?? ''} ` +
          `${SIZES[i % SIZES.length] ?? ''} ${String(i)}`;
        const id = Number(
          insertProduct.run(
            name,
            searchKey(name),
            categories[i % categories.length] ?? null,
            100 + (i % 5000),
            5000 + (i % 30_000),
            at,
            at,
          ).lastInsertRowid,
        );
        sequence += 1;
        const unit = barcode(sequence);
        insertCode.run(id, unit, 'barcode', 1000, at);
        codes.push(unit);
        if (i % 2 === 0) {
          sequence += 1;
          insertCode.run(id, barcode(sequence), 'barcode', 12_000, at);
        }
        if (i % 10 === 0) insertCode.run(id, `INT${String(i)}`, 'internal', 1000, at);
      }
    });
    db.exec('ANALYZE');

    const ownerId = await addUser(ctx, 'Dona Maria', 'owner', '2222');
    const session = withSession(await loginAs(ctx, ownerId, '2222'));
    const get = async (url: string): Promise<number> => {
      const started = performance.now();
      const response = await ctx.app.inject({ method: 'GET', url, ...session });
      const elapsed = performance.now() - started;
      expect(response.statusCode, url).toBe(200);
      return elapsed;
    };

    // Aquecimento (compilação das consultas e do JIT).
    for (let i = 0; i < 20; i += 1) {
      await get('/api/products?q=coca');
      await get(`/api/products/by-code/${codes[i] ?? ''}`);
    }

    const searches = [
      'coca', // muitos resultados: devolve 50 e conta o total
      'acucar uniao', // sem acento, duas palavras
      'LATA guarana',
      'chocolate 90g lacta',
      'pao de acucar 2l',
      '9999', // número no meio do nome
      'xyzabc', // nenhum
      'INT500', // código interno inteiro
      barcode(4321), // código de barras inteiro
    ];
    const searchTimes: number[] = [];
    for (let round = 0; round < 10; round += 1) {
      for (const q of searches) {
        searchTimes.push(await get(`/api/products?q=${encodeURIComponent(q)}`));
      }
      searchTimes.push(await get(`/api/products?categoryId=${String(categories[2] ?? 1)}`));
      searchTimes.push(await get('/api/products?status=all&offset=9900'));
    }

    const lookupTimes: number[] = [];
    for (let i = 0; i < 300; i += 1) {
      const code = codes[(i * 37) % codes.length] ?? '';
      lookupTimes.push(await get(`/api/products/by-code/${code}`));
    }

    const p3 = percentile(searchTimes, 95);
    const p4 = percentile(lookupTimes, 95);
    console.log(
      `P3 (busca no servidor, ${String(PRODUCTS)} produtos): p95 ${p3.toFixed(1)} ms; ` +
        `P4 (consulta por código): p95 ${p4.toFixed(1)} ms`,
    );
    expect(p3).toBeLessThanOrEqual(P3_SERVER_LIMIT_MS);
    expect(p4).toBeLessThanOrEqual(P4_LIMIT_MS);
  }, 120_000);
});
