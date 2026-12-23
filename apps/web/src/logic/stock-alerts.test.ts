import { describe, expect, it } from 'vitest';
import { alertDetail, alertTitle, stockLeft } from './stock-alerts.ts';

const item = (name: string, balanceMilli = 10_000) => ({ name, balanceMilli });

describe('avisos do estoque', () => {
  it('o título concorda com a quantidade', () => {
    expect(alertTitle('expired', 1)).toBe('produto vencido');
    expect(alertTitle('expired', 3)).toBe('produtos vencidos');
  });

  it('cita os primeiros produtos e quantos mais há', () => {
    expect(alertDetail('expired', [item('Iogurte')], 1)).toBe('Iogurte');
    expect(alertDetail('expiring', [item('Coca'), item('Bis')], 2)).toBe('Coca e Bis');
    expect(alertDetail('expiring', [item('Coca'), item('Bis')], 5)).toBe('Coca, Bis e mais 3');
  });

  it('acabando mostra quanto resta', () => {
    expect(alertDetail('below_min', [item('Skol', 6_000), item('Gelo', 0)], 2)).toBe(
      'Skol (restam 6) e Gelo (acabou)',
    );
    expect(stockLeft(1_000)).toBe('resta 1');
    expect(stockLeft(-2_000)).toBe('acabou');
  });
});
