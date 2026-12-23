// Catálogo do caixa: produtos, códigos e preços
// que a tela de venda guarda na memória, para a leitura e a busca não esperarem a rede.
// A primeira carga traz os ativos; as seguintes, só o que mudou desde a anterior (inclusive
// o que foi desativado, para a tela tirar).
import { packPriceCents, type CodeKind, type Promotion } from '@pdv/domain';
import { activePromotions } from '../promotions/promotions.ts';
import type { Database } from '../db/connection.ts';

export interface CatalogCode {
  code: string;
  kind: CodeKind;
  factorMilli: number;
  label: string | null;
  /** Preço desta embalagem: o próprio ou fator × preço da unidade. */
  priceCents: number;
  /** Fardo com preço próprio: não entra em combo. */
  ownPrice: boolean;
}

export interface CatalogProduct {
  id: number;
  name: string;
  active: boolean;
  /** Preço da unidade. */
  priceCents: number;
  codes: CatalogCode[];
}

export interface Catalog {
  products: CatalogProduct[];
  /** Para pedir só o que mudou depois: o maior `updated_at` entregue, nunca no futuro. */
  cursor: string;
  /** `true` quando é a lista inteira (sem `since`). */
  full: boolean;
  /** Os combos ativos, sempre a lista inteira (são poucos). */
  promotions: Promotion[];
}

interface ProductRow {
  id: number;
  name: string;
  active: number;
  price_cents: number;
  updated_at: string;
}

interface CodeRow {
  product_id: number;
  code: string;
  kind: CodeKind;
  factor_milli: number;
  label: string | null;
  own_price_cents: number | null;
}

/**
 * Sem `since`, todos os produtos ativos. Com `since`, os que mudaram desde então (ativos
 * ou não). Pede `>=` e não `>`: dois produtos salvos no mesmo milissegundo não se perdem; o
 * que vier repetido a tela só regrava.
 *
 * Um produto salvo com o relógio adiantado deixava o `cursor` no futuro, e o que mudava
 * depois de acertar o relógio não chegava ao caixa. O `cursor` agora para na hora de agora, e
 * um `since` no futuro traz a lista inteira.
 */
export function saleCatalog(db: Database, now: Date, sinceAsked?: string): Catalog {
  const at = now.toISOString();
  const since = sinceAsked !== undefined && sinceAsked > at ? undefined : sinceAsked;
  const rows = (since === undefined
    ? db
        .prepare(
          'SELECT id, name, active, price_cents, updated_at FROM products WHERE active = 1 ORDER BY id',
        )
        .all()
    : db
        .prepare(
          'SELECT id, name, active, price_cents, updated_at FROM products WHERE updated_at >= ? ORDER BY id',
        )
        .all(since)) as unknown as ProductRow[];

  const codesByProduct = new Map<number, CodeRow[]>();
  const codeRows = (since === undefined
    ? db
        .prepare(
          'SELECT c.product_id, c.code, c.kind, c.factor_milli, c.label, c.own_price_cents ' +
            'FROM product_codes c JOIN products p ON p.id = c.product_id WHERE p.active = 1',
        )
        .all()
    : db
        .prepare(
          'SELECT c.product_id, c.code, c.kind, c.factor_milli, c.label, c.own_price_cents ' +
            'FROM product_codes c JOIN products p ON p.id = c.product_id WHERE p.updated_at >= ?',
        )
        .all(since)) as unknown as CodeRow[];
  for (const row of codeRows) {
    const list = codesByProduct.get(row.product_id);
    if (list === undefined) codesByProduct.set(row.product_id, [row]);
    else list.push(row);
  }

  let cursor = since ?? '';
  const products = rows.map((row): CatalogProduct => {
    if (row.updated_at > cursor) cursor = row.updated_at > at ? at : row.updated_at;
    return {
      id: row.id,
      name: row.name,
      active: row.active === 1,
      priceCents: row.price_cents,
      codes: (codesByProduct.get(row.id) ?? []).map((code) => ({
        code: code.code,
        kind: code.kind,
        factorMilli: code.factor_milli,
        label: code.label,
        priceCents: packPriceCents(row.price_cents, code.factor_milli, code.own_price_cents),
        ownPrice: code.own_price_cents !== null,
      })),
    };
  });
  return { products, cursor, full: since === undefined, promotions: activePromotions(db) };
}
