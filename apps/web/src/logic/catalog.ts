// Catálogo do caixa na memória da tela de venda:
// ler um código e buscar pelo nome não esperam a rede (metas P1 e P3). A primeira carga
// traz os produtos ativos; as seguintes, só o que mudou (o desativado sai). Os combos
// ativos vêm inteiros em toda carga.
import { normalizeCode, searchKey, searchTerms, type CodeKind, type Promotion } from '@pdv/domain';

export interface CatalogCode {
  code: string;
  kind: CodeKind;
  factorMilli: number;
  label: string | null;
  priceCents: number;
  /** Fardo com preço próprio: não entra em combo. */
  ownPrice: boolean;
}

export interface CatalogProduct {
  id: number;
  name: string;
  active: boolean;
  priceCents: number;
  codes: CatalogCode[];
}

export interface CatalogResponse {
  products: CatalogProduct[];
  cursor: string;
  full: boolean;
  /** Os combos ativos, sempre a lista inteira. */
  promotions: Promotion[];
}

export interface CodeMatch {
  product: CatalogProduct;
  code: CatalogCode;
}

interface Entry {
  product: CatalogProduct;
  key: string;
}

export class CatalogIndex {
  private readonly products = new Map<number, Entry>();
  private readonly byCode = new Map<string, CodeMatch>();
  cursor = '';
  promotions: readonly Promotion[] = [];

  get size(): number {
    return this.products.size;
  }

  /** Carga inteira (substitui tudo) ou só o que mudou (regrava e tira os desativados). */
  apply(response: CatalogResponse): void {
    if (response.full) {
      this.products.clear();
      this.byCode.clear();
    }
    for (const product of response.products) {
      this.remove(product.id);
      if (product.active) this.add(product);
    }
    if (response.cursor > this.cursor || response.full) this.cursor = response.cursor;
    this.promotions = response.promotions;
  }

  /** Um produto novo ou alterado nesta tela (cadastro rápido), antes da próxima carga. */
  upsert(product: CatalogProduct): void {
    this.remove(product.id);
    if (product.active) this.add(product);
  }

  private add(product: CatalogProduct): void {
    this.products.set(product.id, { product, key: searchKey(product.name) });
    for (const code of product.codes) this.byCode.set(code.code, { product, code });
  }

  private remove(id: number): void {
    const current = this.products.get(id);
    if (current === undefined) return;
    for (const code of current.product.codes) {
      if (this.byCode.get(code.code)?.product.id === id) this.byCode.delete(code.code);
    }
    this.products.delete(id);
  }

  /** O código como veio do leitor ou do teclado ("pão" e "PAO" são o mesmo). */
  findByCode(raw: string): CodeMatch | null {
    return this.byCode.get(normalizeCode(raw)) ?? null;
  }

  get(id: number): CatalogProduct | null {
    return this.products.get(id)?.product ?? null;
  }

  /**
   * Nome sem acento, palavras em qualquer ordem, em ordem alfabética; o código digitado
   * inteiro vem primeiro. Vêm todos os que servem: a tela diz quantos são.
   */
  search(query: string): CatalogProduct[] {
    const terms = searchTerms(query);
    if (terms.length === 0) return [];
    const exact = this.findByCode(query)?.product ?? null;
    const matches: Entry[] = [];
    for (const entry of this.products.values()) {
      if (entry.product !== exact && terms.every((term) => entry.key.includes(term))) {
        matches.push(entry);
      }
    }
    matches.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.product.id - b.product.id));
    const found = matches.map((entry) => entry.product);
    return exact === null ? found : [exact, ...found];
  }
}
