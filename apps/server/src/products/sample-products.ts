// Produtos de exemplo do ambiente de desenvolvimento. Só roda pelo
// runDevelopmentSeed, que recusa fora do DEV. Os códigos de barras são da faixa 200–299 do
// GS1, reservada para uso interno da loja: não coincidem com produtos reais.
import { isValidGtin, parseBRL, parseUnitCost, searchKey } from '@pdv/domain';
import type { Actor } from '../audit/audit.ts';
import type { Database } from '../db/connection.ts';
import { createProduct, type CodeInput } from './products.ts';

const SAMPLE_ACTOR: Actor = { userId: null, name: 'dados de exemplo' };

interface Sample {
  name: string;
  category: string;
  price: string;
  cost: string;
  /** Embalagens além da unidade: [unidades, preço próprio ou vazio, nome]. */
  packs?: [number, string | null, string][];
  /** Código interno no lugar do código de barras. */
  internal?: string;
  minStock?: number;
  expiry?: boolean | number;
  inactive?: boolean;
}

const SAMPLES: readonly Sample[] = [
  {
    name: 'Coca-Cola Lata 350ml',
    category: 'Refrigerantes e sucos',
    price: '6,00',
    cost: '3,50',
    packs: [[12, null, 'Fardo 12']],
    minStock: 24,
  },
  {
    name: 'Coca-Cola 2L',
    category: 'Refrigerantes e sucos',
    price: '12,00',
    cost: '8,20',
    packs: [[6, null, 'Fardo 6']],
    minStock: 6,
  },
  {
    name: 'Guaraná Lata 350ml',
    category: 'Refrigerantes e sucos',
    price: '5,00',
    cost: '2,90',
    packs: [[12, '54,00', 'Fardo 12']],
    minStock: 24,
  },
  {
    name: 'Suco de Uva 1L',
    category: 'Refrigerantes e sucos',
    price: '9,50',
    cost: '6,10',
    expiry: true,
  },
  {
    name: 'Água Mineral 500ml',
    category: 'Água',
    price: '3,00',
    cost: '1,10',
    packs: [[12, '30,00', 'Fardo 12']],
    minStock: 24,
  },
  {
    name: 'Água com Gás 500ml',
    category: 'Água',
    price: '3,50',
    cost: '1,40',
    packs: [[12, null, 'Fardo 12']],
  },
  {
    name: 'Cerveja Pilsen Lata 350ml',
    category: 'Cervejas',
    price: '4,50',
    cost: '2,85',
    packs: [[12, '49,90', 'Fardo 12']],
    minStock: 48,
  },
  {
    name: 'Cerveja Puro Malte Lata 350ml',
    category: 'Cervejas',
    price: '5,50',
    cost: '3,40',
    packs: [[12, null, 'Fardo 12']],
    minStock: 24,
  },
  {
    name: 'Cerveja Long Neck 330ml',
    category: 'Cervejas',
    price: '8,00',
    cost: '5,20',
    packs: [[6, '45,00', 'Pack 6']],
  },
  { name: 'Energético Lata 473ml', category: 'Bebidas', price: '12,00', cost: '7,50' },
  {
    name: 'Chocolate ao Leite 90g',
    category: 'Doces e chocolates',
    price: '7,50',
    cost: '4,60',
    expiry: true,
  },
  // Custo com 4 casas: caixa de 24 bombons por R$ 20,00.
  {
    name: 'Bombom de Chocolate',
    category: 'Doces e chocolates',
    price: '1,50',
    cost: '0,8333',
    packs: [[24, null, 'Caixa 24']],
    expiry: true,
  },
  { name: 'Chiclete de Menta', category: 'Doces e chocolates', price: '3,00', cost: '1,70' },
  {
    name: 'Wafer de Chocolate',
    category: 'Doces e chocolates',
    price: '4,50',
    cost: '2,60',
    expiry: true,
  },
  {
    name: 'Paçoca Rolha',
    category: 'Doces e chocolates',
    price: '0,75',
    cost: '0,3125',
    packs: [[48, null, 'Pote 48']],
  },
  {
    name: 'Salgadinho de Milho 84g',
    category: 'Salgadinhos',
    price: '9,00',
    cost: '5,80',
    expiry: true,
  },
  {
    name: 'Batata Ondulada 76g',
    category: 'Salgadinhos',
    price: '9,50',
    cost: '6,00',
    expiry: true,
  },
  { name: 'Amendoim Japonês 150g', category: 'Salgadinhos', price: '6,00', cost: '3,40' },
  {
    name: 'Pão Francês',
    category: 'Padaria e lanches',
    price: '0,75',
    cost: '0,40',
    internal: 'PAO',
    expiry: 1,
  },
  {
    name: 'Pão de Queijo',
    category: 'Padaria e lanches',
    price: '3,50',
    cost: '1,50',
    internal: 'PQ',
    expiry: 1,
  },
  {
    name: 'Coxinha de Frango',
    category: 'Padaria e lanches',
    price: '7,00',
    cost: '3,00',
    internal: 'COXINHA',
    expiry: 1,
  },
  {
    name: 'Café Expresso',
    category: 'Padaria e lanches',
    price: '4,00',
    cost: '0,90',
    internal: 'CAFE',
  },
  {
    name: 'Cigarro Box',
    category: 'Cigarros',
    price: '12,50',
    cost: '10,80',
    packs: [[10, null, 'Pacote 10']],
    minStock: 20,
  },
  { name: 'Isqueiro', category: 'Outros', price: '6,00', cost: '3,20' },
  { name: 'Açúcar Cristal 1kg', category: 'Mercearia', price: '6,50', cost: '4,30' },
  { name: 'Arroz Branco 1kg', category: 'Mercearia', price: '8,90', cost: '6,20' },
  {
    name: 'Leite Integral 1L',
    category: 'Mercearia',
    price: '6,00',
    cost: '4,40',
    packs: [[12, null, 'Caixa 12']],
    expiry: 3,
    minStock: 12,
  },
  { name: 'Macarrão Instantâneo 85g', category: 'Mercearia', price: '2,50', cost: '1,45' },
  { name: 'Papel Higiênico 4 Rolos', category: 'Higiene e limpeza', price: '9,90', cost: '6,50' },
  { name: 'Sabonete 90g', category: 'Higiene e limpeza', price: '4,50', cost: '2,70' },
  { name: 'Detergente 500ml', category: 'Higiene e limpeza', price: '3,20', cost: '1,90' },
  { name: 'Gelo 5kg', category: 'Outros', price: '12,00', cost: '5,00', internal: 'GELO' },
  {
    name: 'Picolé de Fruta (fora de linha)',
    category: 'Outros',
    price: '4,00',
    cost: '2,00',
    inactive: true,
  },
];

/** Código de barras da faixa interna 200–299: "200" + 9 dígitos + verificador. */
function sampleBarcode(sequence: number): string {
  const base = `2${String(sequence).padStart(11, '0')}`;
  for (let digit = 0; digit <= 9; digit += 1) {
    if (isValidGtin(`${base}${String(digit)}`)) return `${base}${String(digit)}`;
  }
  throw new Error(`sem dígito verificador para ${base}`);
}

function required<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`Dado de exemplo inválido: ${what}`);
  return value;
}

/** Cria os produtos de exemplo, se ainda não houver nenhum produto. Devolve quantos criou. */
export function seedSampleProducts(db: Database, now = new Date()): number {
  if (Number(db.prepare('SELECT COUNT(*) AS n FROM products').get()?.n) > 0) return 0;
  const categories = new Map(
    (
      db.prepare('SELECT id, name_key FROM categories').all() as { id: number; name_key: string }[]
    ).map((row) => [row.name_key, row.id]),
  );
  let sequence = 0;
  for (const sample of SAMPLES) {
    const codes: CodeInput[] = [];
    if (sample.internal === undefined) {
      sequence += 1;
      codes.push({ code: sampleBarcode(sequence), factorMilli: 1000 });
    } else {
      codes.push({ code: sample.internal, factorMilli: 1000 });
    }
    for (const [units, ownPrice, label] of sample.packs ?? []) {
      sequence += 1;
      codes.push({
        code: sampleBarcode(sequence),
        factorMilli: units * 1000,
        label,
        ownPriceCents: ownPrice === null ? null : required(parseBRL(ownPrice), ownPrice),
      });
    }
    createProduct(
      db,
      {
        name: sample.name,
        categoryId: categories.get(searchKey(sample.category)) ?? null,
        priceCents: required(parseBRL(sample.price), sample.price),
        refCost: required(parseUnitCost(sample.cost), sample.cost),
        minStockMilli: (sample.minStock ?? 0) * 1000,
        tracksExpiry: sample.expiry !== undefined && sample.expiry !== false,
        expiryAlertDays: typeof sample.expiry === 'number' ? sample.expiry : null,
        active: sample.inactive !== true,
        codes,
      },
      SAMPLE_ACTOR,
      now,
    );
  }
  return SAMPLES.length;
}
