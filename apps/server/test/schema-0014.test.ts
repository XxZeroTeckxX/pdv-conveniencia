// Garantias da migração 0014 no próprio banco: no caixa aberto só muda o troco inicial.
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { closeCash, openCash } from '../src/cash/sessions.ts';
import { freshAppDatabase } from './helpers/app-db.ts';

const AT = new Date('2026-12-20T21:00:00.000Z');

describe('migração 0014: o troco inicial do caixa aberto', () => {
  it('muda sozinho, e só com o caixa aberto', () => {
    const { db } = freshAppDatabase();
    const { id } = openCash(db, { openingFloatCents: 1_200_000 }, SYSTEM_ACTOR, AT).session;
    const set = (columns: string) => () =>
      db.prepare(`UPDATE cash_sessions SET ${columns} WHERE id = ?`).run(id);
    set('opening_float_cents = 12000')();
    for (const columns of [
      'opening_float_cents = 12000',
      "opening_float_cents = 9000, opened_by = 'Outra'",
      "opening_float_cents = 9000, business_date = '2026-12-19'",
      'opening_float_cents = 9000, suggested_float_cents = 9000',
      'opening_float_cents = 9000, reopen_count = 1',
      "opening_float_cents = 9000, opened_at = '2026-12-20T20:00:00.000Z'",
    ]) {
      expect(set(columns), columns).toThrow(/troco inicial corrigido/);
    }
    closeCash(
      db,
      {
        count: { notes: { '10000': 1, '2000': 1 }, coinsCents: 0 },
        leftInDrawerCents: 12_000,
        checked: { pix: null, debit: null, credit: null },
        note: null,
      },
      SYSTEM_ACTOR,
      AT,
    );
    expect(set('opening_float_cents = 9000')).toThrow(/troco inicial corrigido/);
    expect(() => db.prepare('DELETE FROM cash_sessions').run()).toThrow(/não pode ser apagado/);
  });
});
