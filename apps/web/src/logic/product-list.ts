// Lista de produtos: os filtros da tela e o lucro, o estoque e a validade de cada
// produto em palavras de todo dia.
import { formatDate, formatQuantity, wholePercent } from '@pdv/domain';
import type { LotView, StockAlert, StockItem } from '../api/types.ts';
import { STOCK_ALERTS, STOCK_ALERT_LABELS } from './stock-alerts.ts';

/** Um aviso do estoque, ou uma das outras formas de ver a lista. Fica no endereço (?ver=). */
export type ProductView = 'todos' | StockAlert | 'menor-lucro' | 'fora-de-linha';

export const PRODUCT_VIEW_LABELS: Readonly<Record<ProductView, string>> = {
  todos: 'Todos',
  ...STOCK_ALERT_LABELS,
  'menor-lucro': 'Menor lucro',
  'fora-de-linha': 'Fora de linha',
};

const VIEWS = Object.keys(PRODUCT_VIEW_LABELS) as ProductView[];

export function readProductView(value: string | null): ProductView {
  return VIEWS.find((view) => view === value) ?? 'todos';
}

export function isAlertView(view: ProductView): view is StockAlert {
  return (STOCK_ALERTS as readonly string[]).includes(view);
}

/** O que pedir ao servidor (`GET /api/stock`). */
export function productListParams(
  view: ProductView,
  query: string,
  categoryId: string,
): URLSearchParams {
  const params = new URLSearchParams();
  const text = query.trim();
  if (isAlertView(view)) params.set('alert', view);
  if (view === 'menor-lucro') {
    params.set('sort', 'margin');
    params.set('status', 'active');
  }
  if (view === 'fora-de-linha') params.set('status', 'inactive');
  // Buscando pelo nome, o fora de linha também aparece: sem isso, a pessoa não o acha e
  // cadastra o mesmo produto outra vez.
  if (view === 'todos' && text !== '') params.set('status', 'all');
  if (text !== '') params.set('q', text);
  if (categoryId !== '') params.set('categoryId', categoryId);
  return params;
}

/**
 * Quanto uma parte é do todo: 3386 de 9030 → "37%"; "−33%" no prejuízo; vazio sem o que dividir.
 */
export function percentText(part: number, whole: number): string {
  const percent = wholePercent(part, whole);
  if (percent === null) return '';
  return percent < 0 ? `−${String(-percent)}%` : `${String(percent)}%`;
}

/** Quanto do preço é lucro, com o custo em centésimos de centavo: R$ 7,00 e R$ 3,2167 → "54%". */
export function profitPercent(priceCents: number, unitCost: number): string {
  const price = priceCents * 100;
  return percentText(price - unitCost, price);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** "Venceu ontem", "Vence hoje", "Vence em 5 dias"; longe, a data. */
export function expiryWhen(isoDate: string, today: string): string {
  const days = daysBetween(today, isoDate);
  if (days < -30) return `Venceu em ${formatDate(isoDate)}`;
  if (days < -1) return `Venceu há ${String(-days)} dias`;
  if (days === -1) return 'Venceu ontem';
  if (days === 0) return 'Vence hoje';
  if (days === 1) return 'Vence amanhã';
  if (days <= 60) return `Vence em ${String(days)} dias`;
  return `Vence em ${formatDate(isoDate)}`;
}

export interface ExpiryNote {
  text: string;
  /** Quanto do estoque, quando não é tudo: "2 vencendo". */
  detail: string | null;
  tone: 'red' | 'orange' | 'soft' | null;
}

function part(qtyMilli: number, one: string, many: string): string {
  return `${formatQuantity(qtyMilli)} ${qtyMilli === 1000 ? one : many}`;
}

/** A validade mais próxima do que está no estoque. */
export function expiryNote(item: StockItem, today: string): ExpiryNote {
  if (item.nextExpiry === null) {
    return { text: item.tracksExpiry ? '—' : 'Sem validade', detail: null, tone: 'soft' };
  }
  const parts: string[] = [];
  if (item.expiredMilli > 0) parts.push(part(item.expiredMilli, 'vencido', 'vencidos'));
  if (item.expiringMilli > 0) parts.push(`${formatQuantity(item.expiringMilli)} vencendo`);
  const everything =
    item.expiredMilli === item.balanceMilli || item.expiringMilli === item.balanceMilli;
  const detail = parts.length === 0 || everything ? null : parts.join(' · ');
  if (item.expiredMilli > 0) {
    return { text: expiryWhen(item.nextExpiry, today), detail, tone: 'red' };
  }
  if (item.expiringMilli > 0) {
    return { text: expiryWhen(item.nextExpiry, today), detail, tone: 'orange' };
  }
  return { text: formatDate(item.nextExpiry), detail, tone: null };
}

/**
 * O estoque por validade: o que chegou em dias diferentes com a mesma data é uma linha só, no
 * quadro e na janela de baixa.
 */
export function groupByExpiry(lots: readonly LotView[]): LotView[] {
  const groups: LotView[] = [];
  for (const lot of lots) {
    const index = groups.findIndex((group) => group.expiryDate === lot.expiryDate);
    const group = groups[index];
    if (group === undefined) groups.push(lot);
    else groups[index] = { ...group, qtyMilli: group.qtyMilli + lot.qtyMilli };
  }
  return groups;
}

/** "3 vendidos sem estoque", ou `null`. */
export function soldWithoutStock(pendingMilli: number): string | null {
  if (pendingMilli >= 0) return null;
  return `${part(-pendingMilli, 'vendido', 'vendidos')} sem estoque`;
}
