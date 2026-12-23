// Estoque de exemplo do ambiente de desenvolvimento. Só roda pelo
// runDevelopmentSeed, que recusa fora do DEV. Dá às telas um caso de cada alerta: lote
// vencido, lote vencendo e produto abaixo do mínimo. O saldo negativo vem das vendas de
// exemplo (o gelo vendido sem entrada, src/sales/sample-sales.ts).
import { addDays, costAtReference, MILLI_PER_UNIT, searchKey, storeDate } from '@pdv/domain';
import type { Actor } from '../audit/audit.ts';
import type { Database } from '../db/connection.ts';
import { createEntry, type EntryLineInput } from './entries.ts';

const SAMPLE_ACTOR: Actor = { userId: null, name: 'dados de exemplo' };

interface SampleProduct {
  id: number;
  name: string;
  tracksExpiry: boolean;
  refCost: number;
  minStockMilli: number;
  packCode: string | null;
  packFactorMilli: number;
}

function sampleProducts(db: Database): Map<string, SampleProduct> {
  const rows = db
    .prepare(
      'SELECT p.id, p.name, p.tracks_expiry, p.ref_cost, p.min_stock_milli, ' +
        '(SELECT code FROM product_codes c WHERE c.product_id = p.id ORDER BY c.factor_milli DESC, c.code LIMIT 1) AS pack_code, ' +
        '(SELECT MAX(factor_milli) FROM product_codes c WHERE c.product_id = p.id) AS pack_factor ' +
        'FROM products p WHERE p.active = 1 ORDER BY p.id',
    )
    .all() as {
    id: number;
    name: string;
    tracks_expiry: number;
    ref_cost: number;
    min_stock_milli: number;
    pack_code: string | null;
    pack_factor: number | null;
  }[];
  return new Map(
    rows.map((row) => [
      searchKey(row.name),
      {
        id: row.id,
        name: row.name,
        tracksExpiry: row.tracks_expiry === 1,
        refCost: row.ref_cost,
        minStockMilli: row.min_stock_milli,
        packCode:
          row.pack_factor !== null && row.pack_factor > MILLI_PER_UNIT ? row.pack_code : null,
        packFactorMilli: row.pack_factor ?? MILLI_PER_UNIT,
      },
    ]),
  );
}

function sampleLine(
  product: SampleProduct,
  packs: number,
  usePack: boolean,
  expiryDate: string | null,
): EntryLineInput {
  const factor = usePack && product.packCode !== null ? product.packFactorMilli : MILLI_PER_UNIT;
  return {
    productId: product.id,
    packCode: usePack ? product.packCode : null,
    packs,
    totalCostCents: costAtReference(product.refCost, packs * factor),
    expiryDate: product.tracksExpiry ? expiryDate : null,
  };
}

/** Cria o estoque de exemplo, se ainda não houver nenhuma movimentação. Devolve as entradas. */
export function seedSampleStock(db: Database, now = new Date()): number {
  if (Number(db.prepare('SELECT COUNT(*) AS n FROM stock_movements').get()?.n) > 0) return 0;
  const products = sampleProducts(db);
  if (products.size === 0) return 0;
  const today = storeDate(now);
  // O gelo fica sem entrada: as vendas de exemplo o deixam negativo.
  const special = new Set(['leite integral 1l', 'pao frances', 'cigarro box', 'gelo 5kg']);

  // Estoque normal: dois fardos ou 20 unidades, e pelo menos o mínimo mais uma dúzia (as
  // vendas de exemplo tiram um pouco sem passar do mínimo), validade de 1 a 3 meses.
  const lines = [...products.entries()]
    .filter(([key]) => !special.has(key))
    .map(([, product], index) => {
      const factor = product.packCode === null ? MILLI_PER_UNIT : product.packFactorMilli;
      const packs = Math.max(
        product.packCode === null ? 20 : 2,
        Math.ceil((product.minStockMilli + 12 * MILLI_PER_UNIT) / factor),
      );
      return sampleLine(product, packs, true, addDays(today, 30 + ((index * 7) % 60)));
    });
  let entries = 0;
  if (lines.length > 0) {
    createEntry(db, { note: 'Estoque inicial de exemplo', lines }, SAMPLE_ACTOR, now);
    entries += 1;
  }

  const leite = products.get('leite integral 1l');
  if (leite !== undefined) {
    // Uma caixa que chegou há 10 dias e venceu há 3 (alerta "vencido").
    const tenDaysAgo = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
    createEntry(
      db,
      { note: 'Caixa antiga', lines: [sampleLine(leite, 1, true, addDays(today, -3))] },
      SAMPLE_ACTOR,
      tenDaysAgo,
    );
    createEntry(
      db,
      { note: null, lines: [sampleLine(leite, 1, true, addDays(today, 20))] },
      SAMPLE_ACTOR,
      now,
    );
    entries += 2;
  }
  const pao = products.get('pao frances');
  if (pao !== undefined) {
    // Fornada de hoje, vence amanhã (alerta "vencendo").
    createEntry(
      db,
      { note: 'Fornada', lines: [sampleLine(pao, 40, false, addDays(today, 1))] },
      SAMPLE_ACTOR,
      now,
    );
    entries += 1;
  }
  const cigarro = products.get('cigarro box');
  if (cigarro !== undefined) {
    // Só 6 maços, abaixo do mínimo de 20.
    createEntry(
      db,
      { note: null, lines: [sampleLine(cigarro, 6, false, null)] },
      SAMPLE_ACTOR,
      now,
    );
    entries += 1;
  }
  return entries;
}
