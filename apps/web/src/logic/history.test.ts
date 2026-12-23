// Histórico: cada ação vira uma frase, e detalhe estranho não derruba a tela.
import { describe, expect, it } from 'vitest';
import source from '../../../server/src/audit/audit.ts?raw';
import type { AuditEntry } from '../api/types.ts';
import { byDay, historyText } from './history.ts';

const NAMES = {
  user: (id: number) => (id === 2 ? 'Pai' : null),
  category: (id: number) => (id === 4 ? 'Águas' : null),
};

let nextId = 1;
function entry(
  action: string,
  details: Record<string, unknown> | null = null,
  entityId: string | null = null,
  at = '2026-12-21T19:05:00.000Z',
): AuditEntry {
  nextId += 1;
  return {
    id: nextId,
    at,
    userId: 1,
    actor: 'Loja',
    action,
    entity: null,
    entityId,
    details,
    ip: '192.168.10.20',
  };
}
const say = (...args: Parameters<typeof entry>) => historyText(entry(...args), NAMES);

describe('histórico em frases', () => {
  it('produto: só o que mudou, com o caminho para ele', () => {
    expect(
      say(
        'product_updated',
        {
          name: 'Halls Menta',
          changes: {
            priceCents: { from: 250, to: 300 },
            refCost: { from: 0, to: 6000 },
            categoryId: { from: null, to: 4 },
            minStockMilli: { from: 0, to: 5000 },
            active: { from: true, to: false },
          },
          codesAdded: [{ code: '789', factorMilli: 1000 }],
        },
        '10',
      ),
    ).toEqual({
      what: 'Mudou Halls Menta',
      details: [
        'Preço: R$\u00a02,50 → R$\u00a03,00',
        'Custo: sem custo → R$\u00a00,60',
        'Categoria: sem categoria → Águas',
        'Avisar quando restar menos de: não avisar → 5',
        'Saiu de linha',
        'Código novo: 789',
      ],
      link: '/produtos/10',
    });
  });

  it('estoque: recebimento, baixa e quantidade corrigida', () => {
    const line = (name: string, qtyMilli: number) => ({ name, qtyMilli, totalCostCents: 1000 });
    expect(
      say(
        'stock_entry_created',
        {
          note: 'Distribuidora',
          lines: [
            line('Coca', 24_000),
            line('Gelo', 10_000),
            line('Bis', 1000),
            line('Skol', 1000),
          ],
        },
        '3',
      ),
    ).toEqual({
      what: 'Recebeu mercadoria: 4 produtos, R$\u00a040,00',
      details: ['Coca (24), Gelo (10), Bis (1) e mais 1', 'Distribuidora'],
      link: '/entradas/3',
    });
    expect(
      say(
        'stock_adjusted',
        { name: 'Coca', reason: 'breakage', qtyMilli: -2000, note: 'Caiu' },
        '1',
      ),
    ).toEqual({
      what: 'Deu baixa em 2 Coca',
      details: ['Quebra', 'Caiu'],
      link: '/produtos/1',
    });
    expect(
      say('stock_counted', { name: 'Coca', previousQtyMilli: -1000, countedQtyMilli: 27_000 }, '1')
        .details,
    ).toEqual(['Estoque: −1 → 27']);
  });

  it('caixa e vendas', () => {
    expect(
      say(
        'cash_closed',
        { businessDate: '2026-12-21', countedCashCents: 6400, differenceCents: -49 },
        '1',
      ),
    ).toEqual({
      what: 'Fechou o caixa de 21/12/2026',
      details: ['Contado: R$\u00a064,00', 'Faltou R$\u00a00,49'],
      link: '/caixa/1',
    });
    expect(
      say(
        'cash_opening_corrected',
        { businessDate: '2026-12-21', previousCents: 1_200_000, openingFloatCents: 12_000 },
        '1',
      ),
    ).toEqual({
      what: 'Corrigiu o troco inicial do caixa de 21/12/2026',
      details: ['Troco inicial: R$\u00a012.000,00 → R$\u00a0120,00'],
      link: '/caixa/1',
    });
    const reopened = (withdrawalCents: number) =>
      say('cash_reopened', { businessDate: '2026-12-21', withdrawalCents }, '1').details;
    expect(reopened(10_200)).toEqual(['Tirado da gaveta: R$\u00a0102,00']);
    expect(reopened(0)).toEqual([]);
    expect(
      say('cash_withdrawal', { cashSessionId: 7, amountCents: 5000, reason: 'Banco' }, '2'),
    ).toEqual({ what: 'Retirou R$\u00a050,00 do caixa', details: ['Banco'], link: '/caixa/7' });
    expect(
      say('sale_cancelled', { reason: 'wrong_entry', refundCents: 1650, note: null }, '3'),
    ).toEqual({
      what: 'Cancelou a venda nº 3',
      details: ['Devolvido: R$\u00a016,50', 'Venda feita errada'],
      link: '/vendas/3',
    });
  });

  it('ajustes, usuário e entrada no sistema', () => {
    const day = { open: true, opensAt: '18:00', closesAt: '00:00' };
    const week = [day, day, day, day, day, day, day];
    expect(
      say('settings_changed', {
        key: 'storeHours',
        from: week,
        to: week.map((item, index) => (index === 5 ? { ...item, closesAt: '02:00' } : item)),
      }),
    ).toMatchObject({
      what: 'Mudou o horário da loja',
      details: ['Sexta: 18:00 às 00:00 → 18:00 às 02:00'],
    });
    expect(
      say('settings_changed', {
        key: 'paymentFeesBps',
        from: { cash: 0, pix: 0, debit: 0, credit: 0 },
        to: { cash: 0, pix: 0, debit: 199, credit: 0 },
      }).details,
    ).toEqual(['Débito: 0,00% → 1,99%']);
    expect(say('user_updated', { active: { from: true, to: false } }, '2')).toMatchObject({
      what: 'Mudou o usuário Pai',
      details: ['Não entra mais no sistema'],
    });
    expect(say('login')).toMatchObject({
      what: 'Entrou',
      details: ['no computador 192.168.10.20'],
    });
  });

  it('detalhe que falta ou de outra versão não derruba a tela', () => {
    for (const action of [
      'user_updated',
      'settings_changed',
      'restore_completed',
      'product_updated',
      'stock_entry_created',
      'stock_adjusted',
      'cash_closed',
      'cash_withdrawal',
      'sale_returned',
      'promotion_updated',
    ]) {
      const strange = { changes: 'x', lines: 7, key: 9, from: [1], to: null, reason: 'novo' };
      expect(say(action).what, action).not.toBe('');
      const shown = say(action, strange);
      expect(shown.what, action).not.toBe('');
      expect(JSON.stringify(shown), action).not.toMatch(/null"|undefined|NaN/);
    }
    expect(say('coisa_nova').what).toBe('coisa_nova');
  });

  it('toda ação que o servidor grava tem frase própria', () => {
    const union = source.slice(source.indexOf('export type AuditAction'));
    const actions = [...union.slice(0, union.indexOf(';')).matchAll(/'([a-z_]+)'/g)].map(
      (match) => match[1] ?? '',
    );
    expect(actions.length).toBeGreaterThan(30);
    for (const action of actions) expect(say(action).what).not.toBe(action);
  });

  it('agrupa pelo dia da loja', () => {
    // 01:30 UTC do dia 22 ainda é 22:30 do dia 21 na loja.
    const list = [
      entry('login', null, null, '2026-12-22T13:00:00.000Z'),
      entry('login', null, null, '2026-12-22T01:30:00.000Z'),
      entry('login', null, null, '2026-12-21T13:00:00.000Z'),
    ];
    expect(byDay(list).map((item) => [item.day, item.entries.length])).toEqual([
      ['2026-12-22', 1],
      ['2026-12-21', 2],
    ]);
  });
});
