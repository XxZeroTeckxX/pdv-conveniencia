// Metas do caixa, medidas sozinhas, depois dos outros testes
// (`npm test`), para a medição não disputar o processador com eles:
// - P1 e P3: achar pelo código e buscar pelo nome no catálogo de 10 mil produtos;
// - P2 com combos: recalcular um carrinho de 50 linhas com 50 combos ativos em até
//   5 ms, no caso pesado em que todos os combos cabem no carrinho e disputam os mesmos
//   produtos.
import { describe, expect, it } from 'vitest';
import { addToCart, cartTotalCents, type CartLine, type Promotion } from '@pdv/domain';
import { CatalogIndex, type CatalogProduct } from './catalog.ts';
import { cartPromotions, lineFromMatch } from './sale-state.ts';

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

describe('metas do caixa', () => {
  it('10 mil produtos: código em até 1 ms (P1) e busca por nome em até 10 ms (P3) no p95', () => {
    const products: CatalogProduct[] = [];
    for (let i = 1; i <= 10_000; i += 1) {
      products.push({
        id: i,
        name: `Produto de teste número ${String(i)} ${i % 2 === 0 ? 'lata' : 'pacote'}`,
        active: true,
        priceCents: 500,
        codes: [
          {
            code: String(2_000_000_000_000 + i),
            kind: 'barcode',
            factorMilli: 1000,
            label: null,
            priceCents: 500,
            ownPrice: false,
          },
        ],
      });
    }
    const catalog = new CatalogIndex();
    catalog.apply({ products, cursor: 'x', full: true, promotions: [] });
    const lookups: number[] = [];
    const searches: number[] = [];
    for (let run = 0; run < 200; run += 1) {
      const code = String(2_000_000_000_000 + ((run * 37) % 10_000) + 1);
      let start = performance.now();
      catalog.findByCode(code);
      lookups.push(performance.now() - start);
      start = performance.now();
      catalog.search(run % 2 === 0 ? 'numero 77 lata' : 'pacote');
      searches.push(performance.now() - start);
    }
    console.log(
      `P1 (código no catálogo do caixa, 10 mil produtos): p95 ${percentile(lookups, 95).toFixed(3)} ms; ` +
        `P3 no caixa (busca por nome): p95 ${percentile(searches, 95).toFixed(2)} ms`,
    );
    expect(percentile(lookups, 95)).toBeLessThan(1);
    expect(percentile(searches, 95)).toBeLessThan(10);
  });

  it('50 linhas e 50 combos recalculados abaixo de 5 ms no p95', () => {
    const products: CatalogProduct[] = [];
    const promotions: Promotion[] = [];
    for (let i = 1; i <= 50; i += 1) {
      const price = 300 + i * 10;
      products.push({
        id: i,
        name: `Produto ${String(i)}`,
        active: true,
        priceCents: price,
        codes: [
          {
            code: `P${String(i)}`,
            kind: 'internal',
            factorMilli: 1000,
            label: null,
            priceCents: price,
            ownPrice: false,
          },
        ],
      });
    }
    for (let k = 1; k <= 50; k += 1) {
      promotions.push({
        id: k,
        type: 'combo',
        name: `Combo ${String(k)}`,
        active: true,
        params: { priceCents: 1500 + (k % 7) * 50 },
        groups: [
          { qtyMilli: 1000, productIds: [k, (k % 50) + 1, ((k + 13) % 50) + 1] },
          { qtyMilli: 2000, productIds: [((k + 7) % 50) + 1, ((k + 29) % 50) + 1] },
        ],
      });
    }
    const catalog = new CatalogIndex();
    catalog.apply({ products, cursor: 'x', full: true, promotions });
    let lines: CartLine[] = [];
    for (let i = 1; i <= 50; i += 1) {
      const match = catalog.findByCode(`P${String(i)}`);
      if (match === null) throw new Error('código sumiu');
      lines = addToCart(lines, lineFromMatch(match), 1 + (i % 3)).lines;
    }
    expect(lines).toHaveLength(50);
    const recalc = (): number => {
      const result = cartPromotions(lines, catalog, catalog.promotions);
      return cartTotalCents(lines) - result.discountCents;
    };
    // Aquecimento: a tela recalcula o tempo todo; o que conta é o regime normal.
    for (let run = 0; run < 20; run += 1) recalc();
    const times: number[] = [];
    let total = 0;
    for (let run = 0; run < 100; run += 1) {
      const start = performance.now();
      total = recalc();
      times.push(performance.now() - start);
    }
    expect(total).toBeLessThan(cartTotalCents(lines));
    console.log(
      `P2 (carrinho de 50 linhas com 50 combos): p95 ${percentile(times, 95).toFixed(2)} ms`,
    );
    expect(percentile(times, 95)).toBeLessThan(5);
  });
});
