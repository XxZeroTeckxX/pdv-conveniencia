// Os avisos do estoque em palavras de todo dia: o que está vencido, perto de vencer,
// acabando ou vendido sem estoque.
import type { StockAlert } from '../api/types.ts';
import { formatStock } from './labels.ts';

/** Na ordem em que pedem ação. */
export const STOCK_ALERTS: readonly StockAlert[] = ['expired', 'expiring', 'below_min', 'negative'];

/** O filtro da lista de produtos. */
export const STOCK_ALERT_LABELS: Readonly<Record<StockAlert, string>> = {
  expired: 'Vencidos',
  expiring: 'Vencendo',
  below_min: 'Acabando',
  negative: 'Vendidos sem estoque',
};

const TITLES: Readonly<Record<StockAlert, readonly [one: string, many: string]>> = {
  expired: ['produto vencido', 'produtos vencidos'],
  expiring: ['produto perto de vencer', 'produtos perto de vencer'],
  below_min: ['produto acabando', 'produtos acabando'],
  negative: ['produto vendido sem estoque', 'produtos vendidos sem estoque'],
};

/** alertTitle('expired', 1) → "produto vencido". O número aparece ao lado, grande. */
export function alertTitle(alert: StockAlert, total: number): string {
  return TITLES[alert][total === 1 ? 0 : 1];
}

/** Os primeiros nomes (e, acabando, quanto resta): "Gelo 5kg, Skol Lata e mais 3". */
export function alertDetail(
  alert: StockAlert,
  items: readonly { name: string; balanceMilli: number }[],
  total: number,
): string {
  const names = items.map((item) =>
    alert === 'below_min' ? `${item.name} (${stockLeft(item.balanceMilli)})` : item.name,
  );
  const more = total - items.length;
  if (more > 0) return `${names.join(', ')} e mais ${String(more)}`;
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} e ${names.at(-1) ?? ''}`;
}

/** 6000 → "restam 6"; 1000 → "resta 1"; 0 ou menos → "acabou". */
export function stockLeft(balanceMilli: number): string {
  if (balanceMilli <= 0) return 'acabou';
  return `${balanceMilli === 1000 ? 'resta' : 'restam'} ${formatStock(balanceMilli)}`;
}
