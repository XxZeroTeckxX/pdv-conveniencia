// Vendas de exemplo do ambiente de desenvolvimento. Só roda pelo
// runDevelopmentSeed, que recusa fora do DEV. Cria o caixa de ontem, com algumas vendas
// (dinheiro com troco, Pix, cartão e pagamento misto) e fechado, para as telas de caixa e,
// depois, os relatórios. O gelo é vendido sem estoque lançado: é o negativo de exemplo.
import {
  addDays,
  CASH_NOTE_VALUES,
  searchKey,
  storeDate,
  zonedInstant,
  type PaymentInput,
} from '@pdv/domain';
import type { Actor } from '../audit/audit.ts';
import { closeCash, openCash } from '../cash/sessions.ts';
import { cashSummary } from '../cash/summary.ts';
import type { Database } from '../db/connection.ts';
import { finalizeSale, type SaleLineInput } from './sales.ts';

const SAMPLE_ACTOR: Actor = { userId: null, name: 'dados de exemplo' };

interface SampleSale {
  /** Hora e minuto da venda (de ontem, no horário da loja). */
  at: [number, number];
  items: [string, number][];
  payments: (total: number) => PaymentInput[];
}

const SAMPLE_SALES: readonly SampleSale[] = [
  {
    at: [18, 45],
    items: [
      ['coca-cola lata 350ml', 2],
      ['salgadinho de milho 84g', 1],
    ],
    payments: () => [{ method: 'cash', amountCents: 5000 }],
  },
  {
    at: [19, 20],
    items: [['cerveja pilsen lata 350ml', 6]],
    payments: (total) => [{ method: 'pix', amountCents: total }],
  },
  {
    at: [20, 5],
    items: [
      ['pao frances', 10],
      ['leite integral 1l', 1],
    ],
    payments: (total) => [{ method: 'debit', amountCents: total }],
  },
  {
    at: [21, 30],
    items: [
      ['gelo 5kg', 2],
      ['agua mineral 500ml', 4],
    ],
    payments: (total) => [
      { method: 'pix', amountCents: 1000 },
      { method: 'cash', amountCents: total - 1000 + 500 },
    ],
  },
  {
    at: [22, 50],
    items: [
      ['energetico lata 473ml', 1],
      ['chocolate ao leite 90g', 2],
    ],
    payments: (total) => [{ method: 'credit', amountCents: total }],
  },
];

/** Contagem que dá o valor exato: notas da maior para a menor e o resto em moedas. */
function exactCount(cents: number): { notes: Record<string, number>; coinsCents: number } {
  let rest = Math.max(0, cents);
  const notes: Record<string, number> = {};
  for (const value of CASH_NOTE_VALUES) {
    const count = Math.floor(rest / value);
    notes[String(value)] = count;
    rest -= count * value;
  }
  return { notes, coinsCents: rest };
}

/**
 * Cria o caixa de ontem com as vendas de exemplo, se o banco ainda não tiver nenhum caixa
 * (caixa de verdade, mesmo no DEV, não é mexido). Devolve quantas vendas criou.
 */
export function seedSampleSales(db: Database, now = new Date()): number {
  const has = (table: string): boolean =>
    Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n) > 0;
  if (has('cash_sessions') || has('sales')) return 0;
  const rows = db
    .prepare(
      'SELECT p.id, p.name, p.price_cents, ' +
        '(SELECT code FROM product_codes c WHERE c.product_id = p.id AND c.factor_milli = 1000 ORDER BY c.code LIMIT 1) AS code ' +
        'FROM products p WHERE p.active = 1',
    )
    .all() as { id: number; name: string; price_cents: number; code: string | null }[];
  const products = new Map(rows.map((row) => [searchKey(row.name), row]));
  if (products.size === 0) return 0;

  const yesterday = addDays(storeDate(now), -1);
  const [year, month, day] = yesterday.split('-').map(Number) as [number, number, number];
  const at = (hour: number, minute: number): Date =>
    zonedInstant(year, month, day, { hour, minute });

  const session = openCash(db, { openingFloatCents: 10_000 }, SAMPLE_ACTOR, at(18, 30)).session;
  let created = 0;
  SAMPLE_SALES.forEach((sample, index) => {
    const lines: SaleLineInput[] = [];
    for (const [key, packs] of sample.items) {
      const product = products.get(key);
      if (product !== undefined) {
        lines.push({
          productId: product.id,
          code: product.code,
          packs,
          unitPriceCents: product.price_cents,
        });
      }
    }
    if (lines.length === 0) return;
    const total = lines.reduce((sum, line) => sum + line.unitPriceCents * line.packs, 0);
    finalizeSale(
      db,
      {
        clientId: `exemplo-${yesterday}-${String(index + 1)}`,
        lines,
        payments: sample.payments(total),
      },
      SAMPLE_ACTOR,
      at(...sample.at),
    );
    created += 1;
  });
  const expected = cashSummary(db, session.id).expectedCashCents;
  closeCash(
    db,
    {
      count: exactCount(expected),
      leftInDrawerCents: Math.min(10_000, expected),
      checked: { pix: null, debit: null, credit: null },
      note: 'Caixa de exemplo',
    },
    SAMPLE_ACTOR,
    at(23, 50),
  );
  return created;
}
