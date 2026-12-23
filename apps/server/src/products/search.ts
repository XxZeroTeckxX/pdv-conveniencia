// Lista e busca de produtos: sem acento, várias palavras em
// qualquer ordem, filtro por categoria e situação. O código digitado inteiro também acha o
// produto, e ele vem primeiro.
import { checkCode, marginBps, searchKey, searchTerms, type CodeKind } from '@pdv/domain';
import type { Database } from '../db/connection.ts';

export type ProductStatusFilter = 'active' | 'inactive' | 'all';

export interface ProductQuery {
  q?: string | undefined;
  /** Id da categoria, ou `'none'` para os produtos sem categoria. */
  categoryId?: number | 'none' | undefined;
  status?: ProductStatusFilter | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface ProductListItem {
  id: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  priceCents: number;
  refCost: number;
  marginBps: number | null;
  active: boolean;
  codes: { code: string; kind: CodeKind; factorMilli: number }[];
}

export interface ProductPage {
  products: ProductListItem[];
  total: number;
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

/** Todas as palavras da busca estão neste texto? Vale como a busca da lista de produtos. */
export function matchesSearch(text: string, query: string): boolean {
  const key = searchKey(text);
  const terms = searchTerms(query);
  return terms.length > 0 && terms.every((term) => key.includes(term));
}

/** Escapa `%`, `_` e `\` para o LIKE (com `ESCAPE '\'`). */
function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

interface ListRow {
  id: number;
  name: string;
  category_id: number | null;
  category_name: string | null;
  price_cents: number;
  ref_cost: number;
  active: number;
  by_code: number;
}

export interface ProductFilter {
  /** " WHERE …" (ou vazio), sobre a tabela products com o apelido p. */
  where: string;
  params: (string | number)[];
  /** Produto do código digitado inteiro, que vem primeiro na lista. */
  codeProductId: number | null;
}

/** Filtro de busca, categoria e situação, o mesmo na tela Produtos e na tela Estoque. */
export function buildProductFilter(db: Database, query: ProductQuery = {}): ProductFilter {
  const filters: string[] = [];
  const params: (string | number)[] = [];
  if (query.status !== 'all') {
    filters.push('p.active = ?');
    params.push(query.status === 'inactive' ? 0 : 1);
  }
  if (query.categoryId === 'none') {
    filters.push('p.category_id IS NULL');
  } else if (query.categoryId !== undefined) {
    filters.push('p.category_id = ?');
    params.push(query.categoryId);
  }

  // Produto do código digitado inteiro (se for um código), mesmo que o nome não bata.
  // Com espaço no meio é busca por nome, não código ("pao frances" não vira "PAOFRANCES"); só
  // números com espaços são o código como está na embalagem ("7 891000 100103").
  const raw = (query.q ?? '').trim();
  const checked = /\s/.test(raw) && !/^[\d\s]+$/.test(raw) ? null : checkCode(raw);
  const codeProductId = checked?.ok
    ? ((
        db.prepare('SELECT product_id FROM product_codes WHERE code = ?').get(checked.code) as
          { product_id: number } | undefined
      )?.product_id ?? null)
    : null;

  const terms = searchTerms(query.q ?? '');
  if (terms.length > 0) {
    const byName = terms.map(() => "p.search_name LIKE ? ESCAPE '\\'").join(' AND ');
    if (codeProductId === null) {
      filters.push(`(${byName})`);
    } else {
      filters.push(`((${byName}) OR p.id = ?)`);
    }
    params.push(...terms.map(likeContains));
    if (codeProductId !== null) params.push(codeProductId);
  }

  return {
    where: filters.length > 0 ? ` WHERE ${filters.join(' AND ')}` : '',
    params,
    codeProductId,
  };
}

export function searchProducts(db: Database, query: ProductQuery = {}): ProductPage {
  const { where, params, codeProductId } = buildProductFilter(db, query);
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM products p${where}`).get(...params)?.n,
  );
  const limit = Math.min(Math.max(query.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const offset = Math.max(query.offset ?? 0, 0);
  const rows = db
    .prepare(
      'SELECT p.id, p.name, p.category_id, c.name AS category_name, p.price_cents, ' +
        'p.ref_cost, p.active, (p.id = ?) AS by_code ' +
        `FROM products p LEFT JOIN categories c ON c.id = p.category_id${where} ` +
        'ORDER BY by_code DESC, p.search_name, p.id LIMIT ? OFFSET ?',
    )
    .all(codeProductId ?? 0, ...params, limit, offset) as unknown as ListRow[];

  const codesByProduct = new Map<number, ProductListItem['codes']>();
  if (rows.length > 0) {
    const placeholders = rows.map(() => '?').join(', ');
    const codeRows = db
      .prepare(
        'SELECT product_id, code, kind, factor_milli FROM product_codes ' +
          `WHERE product_id IN (${placeholders}) ORDER BY factor_milli, code`,
      )
      .all(...rows.map((row) => row.id)) as unknown as {
      product_id: number;
      code: string;
      kind: CodeKind;
      factor_milli: number;
    }[];
    for (const row of codeRows) {
      const list = codesByProduct.get(row.product_id) ?? [];
      list.push({ code: row.code, kind: row.kind, factorMilli: row.factor_milli });
      codesByProduct.set(row.product_id, list);
    }
  }

  return {
    total,
    products: rows.map((row) => ({
      id: row.id,
      name: row.name,
      categoryId: row.category_id,
      categoryName: row.category_name,
      priceCents: row.price_cents,
      refCost: row.ref_cost,
      marginBps: marginBps(row.price_cents, row.ref_cost),
      active: row.active === 1,
      codes: codesByProduct.get(row.id) ?? [],
    })),
  };
}
