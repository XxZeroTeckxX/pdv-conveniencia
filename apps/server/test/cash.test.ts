// Caixa: abertura, sangria e suprimento, fechamento, reabertura e aviso.
import { CASH_REOPEN_REASON, DEFAULT_SETTINGS } from '@pdv/domain';
import { describe, expect, it } from 'vitest';
import { listAudit, type Actor } from '../src/audit/audit.ts';
import { addCashMovement, undoCashMovement } from '../src/cash/movements.ts';
import {
  cashCurrent,
  cashStatus,
  closeCash,
  correctOpeningFloat,
  getCashReport,
  listCashSessions,
  openCash,
  reopenCash,
  type CashReport,
  type CloseCashInput,
  type SeenCash,
} from '../src/cash/sessions.ts';
import type { Database } from '../src/db/connection.ts';
import { updateSettings } from '../src/settings/settings.ts';
import { freshAppDatabase } from './helpers/app-db.ts';
import { product, SAT_20H, sell, twoDays } from './helpers/two-days.ts';

const ANA: Actor = { userId: null, name: 'Ana' };
const BIA: Actor = { userId: null, name: 'Bia' };
// 18/12/2026 é sexta (loja das 18:00 às 02:00); a loja fica em UTC−3.
const FRI_18H = new Date('2026-12-18T21:00:00.000Z');
const FRI_23H = new Date('2026-12-19T02:00:00.000Z');
const SAT_01H = new Date('2026-12-19T04:00:00.000Z');
const SAT_0259 = new Date('2026-12-19T05:59:59.000Z');
const SAT_03H = new Date('2026-12-19T06:00:00.000Z');
const SAT_18H = new Date('2026-12-19T21:00:00.000Z');

function closeInput(overrides: Partial<CloseCashInput> = {}): CloseCashInput {
  return {
    count: { notes: { '5000': 2, '2000': 1 }, coinsCents: 350 },
    leftInDrawerCents: 10000,
    checked: { pix: null, debit: null, credit: null },
    note: null,
    ...overrides,
  };
}

/** O que a tela mostrou no passo "Confira". */
function seenIn({ session, summary }: CashReport): SeenCash {
  const { pix, debit, credit } = summary.netByMethod;
  return {
    sessionId: session.id,
    reopenCount: session.reopenCount,
    expectedCashCents: summary.expectedCashCents,
    totals: { pix, debit, credit },
  };
}

function expectError(work: () => unknown, code: string): void {
  expect(work).toThrow(expect.objectContaining({ code }) as Error);
}

function actions(db: Database): string[] {
  return listAudit(db)
    .map((entry) => entry.action)
    .filter((action) => action.startsWith('cash_'))
    .reverse();
}

describe('abertura', () => {
  it('abre com o fundo informado; o primeiro caixa não tem sugestão', () => {
    const { db } = freshAppDatabase();
    const current = cashCurrent(db, FRI_18H);
    expect(current.open).toBeNull();
    expect(current.opening).toEqual({
      businessDate: '2026-12-18',
      suggestedFloatCents: null,
      blocked: null,
    });

    const report = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    expect(report.session).toMatchObject({
      businessDate: '2026-12-18',
      status: 'open',
      openedBy: 'Ana',
      openingFloatCents: 10000,
      suggestedFloatCents: null,
      reopenCount: 0,
      deadline: '2026-12-19T06:00:00.000Z',
      closing: null,
    });
    expect(report.summary.expectedCashCents).toBe(10000);
    expect(report.overdue).toBe(false);
    expect(actions(db)).toEqual(['cash_opened']);
    expect(listAudit(db)[0]?.details).toEqual({
      businessDate: '2026-12-18',
      openingFloatCents: 10000,
      suggestedFloatCents: null,
    });
  });

  it('um só caixa aberto', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 0 }, ANA, FRI_18H);
    expectError(() => openCash(db, { openingFloatCents: 0 }, BIA, SAT_18H), 'CASH_ALREADY_OPEN');
  });

  it('recusa fundo negativo, fracionado ou acima do limite', () => {
    const { db } = freshAppDatabase();
    for (const value of [-1, 10.5, 10_000_001]) {
      expectError(
        () => openCash(db, { openingFloatCents: value }, ANA, FRI_18H),
        'CASH_AMOUNT_INVALID',
      );
    }
  });

  it('data do caixa depois da meia-noite: sábado à 01:00 ainda é sexta', () => {
    const { db } = freshAppDatabase();
    const report = openCash(db, { openingFloatCents: 0 }, ANA, SAT_01H);
    expect(report.session.businessDate).toBe('2026-12-18');
  });

  it('a próxima abertura sugere o que ficou na gaveta', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    closeCash(db, closeInput({ leftInDrawerCents: 8000 }), ANA, FRI_23H);
    expect(cashCurrent(db, SAT_18H).opening).toEqual({
      businessDate: '2026-12-19',
      suggestedFloatCents: 8000,
      blocked: null,
    });
    const report = openCash(db, { openingFloatCents: 7500 }, BIA, SAT_18H);
    expect(report.session).toMatchObject({ openingFloatCents: 7500, suggestedFloatCents: 8000 });
  });

  it('depois de fechar, não abre outro caixa na mesma data: reabre-se o fechado', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    closeCash(db, closeInput(), ANA, FRI_23H);
    const current = cashCurrent(db, SAT_01H);
    expect(current.opening?.blocked).toMatch(/sexta, 18\/12\/2026 já foi aberto e fechado/);
    expect(current.reopenable?.businessDate).toBe('2026-12-18');
    expectError(() => openCash(db, { openingFloatCents: 0 }, ANA, SAT_01H), 'CASH_DATE_USED');
  });
});

describe('troco inicial digitado errado', () => {
  const correct = (db: Database, id: number, openingFloatCents: number, fromCents: number) =>
    correctOpeningFloat(db, id, { openingFloatCents, fromCents }, BIA, FRI_23H);

  it('corrige com o caixa aberto, e a conta e o fechamento seguem o certo', () => {
    const { db } = freshAppDatabase();
    const { id } = openCash(db, { openingFloatCents: 1_200_000 }, ANA, FRI_18H).session;
    const report = correct(db, id, 12_000, 1_200_000);
    expect(report.session).toMatchObject({ openingFloatCents: 12_000, openedBy: 'Ana' });
    expect(report.summary.expectedCashCents).toBe(12_000);
    expect(actions(db)).toEqual(['cash_opened', 'cash_opening_corrected']);
    expect(listAudit(db)[0]?.details).toEqual({
      businessDate: '2026-12-18',
      previousCents: 1_200_000,
      openingFloatCents: 12_000,
    });
    const closed = closeCash(db, closeInput(), ANA, FRI_23H);
    expect(closed.session.closing).toMatchObject({ differenceCents: 350 });
    expectError(() => correct(db, id, 10_000, 12_000), 'CASH_NOT_OPEN');
    expectError(() => correct(db, 999, 10_000, 12_000), 'CASH_NOT_FOUND');
  });

  it('a mesma correção de novo não registra outra; a de outro computador é mostrada', () => {
    const { db } = freshAppDatabase();
    const { id } = openCash(db, { openingFloatCents: 1_200_000 }, ANA, FRI_18H).session;
    correct(db, id, 12_000, 1_200_000);
    expect(correct(db, id, 12_000, 1_200_000).session.openingFloatCents).toBe(12_000);
    expect(actions(db)).toHaveLength(2);
    expect(() => correct(db, id, 15_000, 1_200_000)).toThrow(/já foi corrigido para R\$\s120,00/);
    expect(correct(db, id, 15_000, 12_000).session.openingFloatCents).toBe(15_000);
  });

  it('não deixa a gaveta com menos do que saiu dela', () => {
    const { db } = freshAppDatabase();
    const { id } = openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H).session;
    addCashMovement(db, { type: 'withdrawal', amountCents: 8000, reason: 'Gelo' }, ANA, FRI_18H);
    expectError(() => correct(db, id, 7999, 10_000), 'CASH_OPENING_TOO_SMALL');
    expect(correct(db, id, 8000, 10_000).summary.expectedCashCents).toBe(0);
    for (const value of [-1, 10.5, 10_000_001]) {
      expectError(() => correct(db, id, value, 8000), 'CASH_AMOUNT_INVALID');
    }
  });
});

describe('sangria e suprimento', () => {
  it('entram nas contas; o esperado acompanha', () => {
    const { db } = freshAppDatabase();
    const { session } = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    addCashMovement(db, { type: 'supply', amountCents: 5000, reason: ' Troco ' }, ANA, FRI_18H);
    const withdrawal = addCashMovement(
      db,
      { type: 'withdrawal', amountCents: 12000, reason: 'Depósito no banco' },
      BIA,
      FRI_23H,
    );
    expect(withdrawal).toMatchObject({
      type: 'withdrawal',
      amountCents: 12000,
      reason: 'Depósito no banco',
      actor: 'Bia',
      reversedAt: null,
    });
    const report = getCashReport(db, session.id, FRI_23H);
    expect(report?.summary).toMatchObject({
      openingFloatCents: 10000,
      suppliesCents: 5000,
      withdrawalsCents: 12000,
      expectedCashCents: 3000,
    });
    expect(report?.movements.map((item) => item.reason)).toEqual(['Troco', 'Depósito no banco']);
    expect(actions(db)).toEqual(['cash_opened', 'cash_supply', 'cash_withdrawal']);
  });

  it('valor e motivo obrigatórios', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    const add = (input: { type: string; amountCents: number; reason: string }) => () =>
      addCashMovement(db, input, ANA, FRI_18H);
    expectError(add({ type: 'supply', amountCents: 100, reason: '  ' }), 'CASH_REASON_REQUIRED');
    expectError(
      add({ type: 'supply', amountCents: 100, reason: 'x'.repeat(201) }),
      'CASH_REASON_TOO_LONG',
    );
    expectError(add({ type: 'supply', amountCents: 0, reason: 'Troco' }), 'CASH_AMOUNT_INVALID');
    expectError(add({ type: 'supply', amountCents: 1.5, reason: 'Troco' }), 'CASH_AMOUNT_INVALID');
    expectError(
      add({ type: 'refund', amountCents: 100, reason: 'x' }),
      'CASH_MOVEMENT_TYPE_INVALID',
    );
  });

  it('a sangria não passa do que deve haver na gaveta', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    expectError(
      () =>
        addCashMovement(db, { type: 'withdrawal', amountCents: 10001, reason: 'x' }, ANA, FRI_18H),
      'CASH_WITHDRAWAL_TOO_BIG',
    );
    addCashMovement(db, { type: 'withdrawal', amountCents: 10000, reason: 'Tudo' }, ANA, FRI_18H);
  });

  it('sem caixa aberto, não lança', () => {
    const { db } = freshAppDatabase();
    expectError(
      () => addCashMovement(db, { type: 'supply', amountCents: 100, reason: 'x' }, ANA, FRI_18H),
      'CASH_NOT_OPEN',
    );
  });

  it('desfazer: sai das contas, uma vez só e com o caixa aberto', () => {
    const { db } = freshAppDatabase();
    const { session } = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    const wrong = addCashMovement(
      db,
      { type: 'withdrawal', amountCents: 5000, reason: 'Digitado errado' },
      ANA,
      FRI_18H,
    );
    const undone = undoCashMovement(db, wrong.id, BIA, FRI_23H);
    expect(undone).toMatchObject({ reversedAt: FRI_23H.toISOString(), reversedBy: 'Bia' });
    expect(getCashReport(db, session.id, FRI_23H)?.summary.expectedCashCents).toBe(10000);
    // De novo (a resposta se perdeu): é o que a pessoa queria, e nada muda.
    expect(undoCashMovement(db, wrong.id, ANA, SAT_01H)).toEqual(undone);
    expect(actions(db).filter((action) => action === 'cash_movement_reversed')).toHaveLength(1);
    expectError(() => undoCashMovement(db, 999, ANA, FRI_23H), 'CASH_MOVEMENT_NOT_FOUND');

    const other = addCashMovement(
      db,
      { type: 'supply', amountCents: 100, reason: 'x' },
      ANA,
      FRI_23H,
    );
    closeCash(db, closeInput(), ANA, FRI_23H);
    expectError(() => undoCashMovement(db, other.id, ANA, FRI_23H), 'CASH_NOT_OPEN');
    expect(actions(db)).toContain('cash_movement_reversed');
  });

  it('desfazer um suprimento não deixa a gaveta negativa', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 0 }, ANA, FRI_18H);
    const supply = addCashMovement(
      db,
      { type: 'supply', amountCents: 5000, reason: 'Troco' },
      ANA,
      FRI_18H,
    );
    addCashMovement(db, { type: 'withdrawal', amountCents: 4000, reason: 'Gás' }, ANA, FRI_18H);
    expectError(() => undoCashMovement(db, supply.id, ANA, FRI_18H), 'CASH_UNDO_NEGATIVE');
  });
});

describe('fechamento', () => {
  it('grava a contagem, o esperado, a diferença e a conferência', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    addCashMovement(db, { type: 'supply', amountCents: 5000, reason: 'Troco' }, ANA, FRI_18H);
    const report = closeCash(
      db,
      closeInput({
        count: { notes: { '5000': 2, '2000': 2 }, coinsCents: 950 },
        leftInDrawerCents: 10000,
        checked: { pix: 0, debit: null, credit: 1250 },
        note: '  Faltou uma moeda  ',
      }),
      BIA,
      FRI_23H,
    );
    expect(report.session.status).toBe('closed');
    expect(report.session.closing).toEqual({
      closedAt: FRI_23H.toISOString(),
      closedBy: 'Bia',
      count: {
        notes: { '20000': 0, '10000': 0, '5000': 2, '2000': 2, '1000': 0, '500': 0, '200': 0 },
        coinsCents: 950,
      },
      countedCashCents: 14950,
      expectedCashCents: 15000,
      differenceCents: -50,
      leftInDrawerCents: 10000,
      takenOutCents: 4950,
      totals: { pix: 0, debit: 0, credit: 0 },
      checked: { pix: 0, debit: null, credit: 1250 },
      note: 'Faltou uma moeda',
    });
    expect(report.overdue).toBe(false);
    expect(report.canReopen).toBe(true);
    expect(actions(db)).toEqual(['cash_opened', 'cash_supply', 'cash_closed']);
    expect(listAudit(db)[0]?.details).toMatchObject({
      countedCashCents: 14950,
      expectedCashCents: 15000,
      differenceCents: -50,
    });
  });

  it('o que fica na gaveta não passa do contado; contagem inválida recusada', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    expectError(
      () => closeCash(db, closeInput({ leftInDrawerCents: 12351 }), ANA, FRI_23H),
      'CASH_LEFT_TOO_BIG',
    );
    expectError(
      () =>
        closeCash(db, closeInput({ count: { notes: { '300': 1 }, coinsCents: 0 } }), ANA, FRI_23H),
      'CASH_COUNT_INVALID',
    );
    expectError(
      () =>
        closeCash(
          db,
          closeInput({ checked: { pix: -10_000_001, debit: null, credit: null } }),
          ANA,
          FRI_23H,
        ),
      'CASH_AMOUNT_INVALID',
    );
    expectError(
      () => closeCash(db, closeInput({ note: 'x'.repeat(401) }), ANA, FRI_23H),
      'CASH_NOTE_TOO_LONG',
    );
    expect(cashStatus(db, FRI_23H).open).not.toBeNull();
  });

  it('sem caixa aberto, não fecha', () => {
    const { db } = freshAppDatabase();
    expectError(() => closeCash(db, closeInput(), ANA, FRI_23H), 'CASH_NOT_OPEN');
  });

  it('estorno maior que as vendas do dia: o Pix negativo se confere', () => {
    const { db } = freshAppDatabase();
    // Sábado: nada vendido, e devoluções de vendas de sexta no Pix e no débito.
    twoDays(db);
    const input = closeInput({
      count: { notes: { '5000': 1 }, coinsCents: 0 },
      leftInDrawerCents: 5000,
      checked: { pix: -500, debit: -771, credit: 0 },
    });
    const { closing } = closeCash(db, input, ANA, SAT_20H).session;
    expect(closing).toMatchObject({
      totals: { pix: -500, debit: -771, credit: 0 },
      checked: { pix: -500, debit: -771, credit: 0 },
    });
  });
});

describe('fechamento: só o caixa e a conta que a tela mostrou', () => {
  it('a tela parada em sexta não fecha o caixa de sábado', () => {
    const { db } = freshAppDatabase();
    const friday = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    const seen = seenIn(friday);
    // Outro computador fecha a sexta, com outra contagem, e abre o sábado com o mesmo troco.
    closeCash(db, closeInput({ note: 'No outro' }), BIA, FRI_23H);
    const saturday = openCash(db, { openingFloatCents: 10000 }, BIA, SAT_18H);
    let caught: unknown;
    try {
      closeCash(db, closeInput({ seen }), ANA, SAT_18H);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: 'CASH_SESSION_CLOSED',
      status: 409,
      message: 'O caixa de sexta, 18/12/2026 já foi fechado.',
      details: { sessionId: friday.session.id },
    });
    expect(getCashReport(db, saturday.session.id, SAT_18H)?.session.status).toBe('open');
  });

  it('venda no meio, noutro aparelho: não fecha, e devolve a conta de agora', () => {
    const { db } = freshAppDatabase();
    const coca = product(db, 'Coca', null, 500, 30_000, 'COCA');
    const opened = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    const line = { productId: coca, code: 'COCA', packs: 1, unitPriceCents: 500 };
    for (const method of ['cash', 'pix', 'debit', 'credit'] as const) {
      const seen = seenIn(getCashReport(db, opened.session.id, FRI_23H) ?? opened);
      sell(db, { lines: [line], payments: [{ method, amountCents: 500 }] });
      let caught: unknown;
      try {
        closeCash(db, closeInput({ seen }), ANA, FRI_23H);
      } catch (error) {
        caught = error;
      }
      expect(caught, method).toMatchObject({ code: 'CASH_CHANGED', status: 409 });
      const { report } = (caught as { details: { report: CashReport } }).details;
      expect(report.summary.netByMethod[method], method).toBe(500);
      expect(report.session.status, method).toBe('open');
    }
    // Conferida a conta de agora, fecha.
    const now = getCashReport(db, opened.session.id, FRI_23H) ?? opened;
    expect(closeCash(db, closeInput({ seen: seenIn(now) }), ANA, FRI_23H).session.closing).toEqual(
      expect.objectContaining({
        expectedCashCents: 10500,
        totals: { pix: 500, debit: 500, credit: 500 },
      }),
    );
  });

  it('reaberto no meio: não fecha com a contagem de antes', () => {
    const { db } = freshAppDatabase();
    const opened = openCash(db, { openingFloatCents: 12350 }, ANA, FRI_18H);
    const seen = seenIn(opened);
    closeCash(db, closeInput({ leftInDrawerCents: 12350 }), BIA, FRI_23H);
    // Nada foi tirado ao fechar: a conta é a mesma, mas o caixa já é outro.
    reopenCash(db, opened.session.id, BIA, FRI_23H);
    expectError(() => closeCash(db, closeInput({ seen }), ANA, FRI_23H), 'CASH_CHANGED');
  });

  it('o mesmo fechamento de novo devolve o que foi gravado', () => {
    const { db } = freshAppDatabase();
    const opened = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    const input = closeInput({
      seen: seenIn(opened),
      checked: { pix: 0, debit: null, credit: 1250 },
      note: ' Tudo certo ',
    });
    const first = closeCash(db, input, ANA, FRI_23H);
    expect(closeCash(db, input, ANA, SAT_01H)).toEqual(first);
    expect(actions(db)).toEqual(['cash_opened', 'cash_closed']);
    for (const changed of [
      { count: { notes: { '5000': 3 }, coinsCents: 0 } },
      { leftInDrawerCents: 9999 },
      { checked: { pix: 0, debit: 0, credit: 1250 } },
      { note: 'Outra' },
    ]) {
      expectError(
        () => closeCash(db, { ...input, ...changed }, ANA, SAT_01H),
        'CASH_SESSION_CLOSED',
      );
    }
  });
});

describe('reabertura', () => {
  it('reabre o último caixa; o que foi retirado no fechamento vira sangria', () => {
    const { db } = freshAppDatabase();
    const { session } = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    // Contou R$ 123,50 (esperado R$ 100,00: sobra de R$ 23,50), deixou R$ 100,00.
    closeCash(db, closeInput({ note: 'Sobra' }), ANA, FRI_23H);
    const report = reopenCash(db, session.id, BIA, SAT_01H);
    expect(report.session).toMatchObject({ status: 'open', reopenCount: 1, closing: null });
    expect(report.movements).toEqual([
      expect.objectContaining({
        type: 'withdrawal',
        amountCents: 2350,
        reason: CASH_REOPEN_REASON,
        actor: 'Bia',
      }),
    ]);
    // Na gaveta ficou R$ 100,00, mas a sobra de R$ 23,50 continua aparecendo.
    expect(report.summary.expectedCashCents).toBe(7650);
    expect(actions(db)).toEqual(['cash_opened', 'cash_closed', 'cash_reopened']);
    expect(listAudit(db)[0]?.details).toMatchObject({
      businessDate: '2026-12-18',
      withdrawalCents: 2350,
      previousClosing: { countedCashCents: 12350, expectedCashCents: 10000, note: 'Sobra' },
    });

    // Fecha de novo: o novo fechamento substitui o anterior.
    const closed = closeCash(
      db,
      closeInput({ count: { notes: { '5000': 2 }, coinsCents: 0 } }),
      ANA,
      SAT_0259,
    );
    expect(closed.session.reopenCount).toBe(1);
    expect(closed.session.closing).toMatchObject({
      countedCashCents: 10000,
      expectedCashCents: 7650,
      differenceCents: 2350,
    });
  });

  it('nada retirado no fechamento: reabre sem sangria', () => {
    const { db } = freshAppDatabase();
    const { session } = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    closeCash(db, closeInput({ leftInDrawerCents: 12350 }), ANA, FRI_23H);
    const report = reopenCash(db, session.id, ANA, FRI_23H);
    expect(report.movements).toEqual([]);
    expect(report.summary.expectedCashCents).toBe(10000);
  });

  it('o dinheiro tirado ao fechar está na gaveta: reabre sem sangria', () => {
    const { db } = freshAppDatabase();
    const { session } = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    // Digitou 10 notas de R$ 100 em vez de 1: "tire R$ 900,00", que nunca existiram.
    closeCash(db, closeInput({ count: { notes: { '10000': 10 }, coinsCents: 0 } }), ANA, FRI_23H);
    const report = reopenCash(db, session.id, ANA, FRI_23H, null, { takenOutBack: true });
    expect(report.movements).toEqual([]);
    expect(report.summary.expectedCashCents).toBe(10000);
    expect(listAudit(db)[0]?.details).toMatchObject({
      withdrawalCents: 0,
      previousClosing: { takenOutCents: 90000 },
    });
  });

  it('contagem errada, com o dinheiro já fora: vale o que saiu de verdade', () => {
    const { db } = freshAppDatabase();
    const { session } = openCash(db, { openingFloatCents: 15_200 }, ANA, FRI_18H);
    // Na gaveta há 1×100, 1×50 e R$ 2,00; contou 2×50. A conta era tirar R$ 152,00; saíram 102.
    const wrong = { notes: { '10000': 1, '5000': 2 }, coinsCents: 200 };
    closeCash(db, closeInput({ count: wrong, leftInDrawerCents: 5000 }), ANA, FRI_23H);
    const report = reopenCash(db, session.id, ANA, FRI_23H, null, { takenOutCents: 10_200 });
    expect(report.movements).toMatchObject([
      { type: 'withdrawal', amountCents: 10_200, reason: CASH_REOPEN_REASON },
    ]);
    expect(report.summary.expectedCashCents).toBe(5000);
    expect(listAudit(db)[0]?.details).toMatchObject({
      withdrawalCents: 10_200,
      previousClosing: { takenOutCents: 15_200 },
    });
    for (const takenOutCents of [-1, 1.5, 10_000_001]) {
      expectError(
        () => reopenCash(db, session.id, ANA, FRI_23H, null, { takenOutCents }),
        'CASH_AMOUNT_INVALID',
      );
    }
  });

  it('já reaberto com outra resposta sobre o dinheiro: diz o que valeu', () => {
    const reopenTwice = (first: number, second: number): (() => unknown) => {
      const { db } = freshAppDatabase();
      const { session } = openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H);
      closeCash(db, closeInput(), ANA, FRI_23H);
      reopenCash(db, session.id, ANA, FRI_23H, null, { takenOutCents: first });
      return () => reopenCash(db, session.id, BIA, SAT_01H, null, { takenOutCents: second });
    };
    expect(reopenTwice(0, 2350)).toThrow(
      'O caixa já foi reaberto, sem contar R$\u00a023,50 como tirados da gaveta. ' +
        'Se esse dinheiro saiu, use Retirar dinheiro.',
    );
    expect(reopenTwice(2350, 0)).toThrow(
      'O caixa já foi reaberto, contando R$\u00a023,50 como tirados da gaveta. ' +
        'Se não foi isso, use Desfazer nessa retirada.',
    );
    // A mesma resposta é o pedido repetido.
    expect(reopenTwice(2350, 2350)()).toMatchObject({ session: { reopenCount: 1 } });
    expect(reopenTwice(0, 0)()).toMatchObject({ session: { reopenCount: 1 } });
  });

  it('reabrir de novo devolve o caixa já reaberto', () => {
    const { db } = freshAppDatabase();
    const { session } = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    closeCash(db, closeInput(), ANA, FRI_23H);
    const first = reopenCash(db, session.id, ANA, FRI_23H);
    expect(reopenCash(db, session.id, BIA, SAT_01H)).toEqual(first);
    expect(first.session.reopenCount).toBe(1);
    expect(actions(db).filter((action) => action === 'cash_reopened')).toHaveLength(1);
  });

  it('o relógio já esteve adiantado: o caixa de hoje reabre, mesmo sem ser o último', () => {
    const { db } = freshAppDatabase();
    // Era sexta, com o relógio no sábado: o caixa ficou com a data do sábado.
    const ahead = openCash(db, { openingFloatCents: 10000 }, ANA, SAT_18H).session;
    closeCash(db, closeInput(), ANA, SAT_18H);
    // Relógio certo: abre e fecha a sexta, que passa a ser o último caixa.
    const friday = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H).session;
    closeCash(db, closeInput(), ANA, FRI_23H);
    // De madrugada ainda se reabre a sexta.
    expect(cashCurrent(db, SAT_01H).reopenable?.id).toBe(friday.id);
    // Sábado de verdade: o caixa da data já foi usado, e é o dele que se reabre.
    const current = cashCurrent(db, SAT_18H);
    expect(current.opening?.blocked).toMatch(/reabra-o/);
    expect(current.reopenable?.id).toBe(ahead.id);
    expect(getCashReport(db, ahead.id, SAT_18H)?.canReopen).toBe(true);
    expect(getCashReport(db, friday.id, SAT_18H)?.canReopen).toBe(false);
    expect(reopenCash(db, ahead.id, ANA, SAT_18H).session.status).toBe('open');
    // Com ele aberto, o outro não reabre.
    expect(getCashReport(db, friday.id, SAT_01H)?.canReopen).toBe(false);
  });

  it('o relógio esteve adiantado: a tela oferece o caixa de hoje, e não o de amanhã', () => {
    const { db } = freshAppDatabase();
    const friday = openCash(db, { openingFloatCents: 10_000 }, ANA, FRI_18H).session;
    closeCash(db, closeInput(), ANA, new Date('2026-12-18T22:00:00.000Z'));
    // O relógio pula para sábado: alguém abre e fecha um caixa, e ele é acertado.
    const saturday = openCash(db, { openingFloatCents: 10_000 }, ANA, SAT_18H).session;
    closeCash(db, closeInput(), ANA, SAT_18H);
    const later = cashCurrent(db, FRI_23H);
    expect(later.opening?.blocked).toMatch(/reabra-o/);
    expect(later.reopenable?.id).toBe(friday.id);
    expect(cashStatus(db, FRI_23H)).toMatchObject({ today: '2026-12-18', canReopen: true });
    // Reaberto e fechado de novo: de madrugada, hoje ainda é a noite dele, que não é o último.
    reopenCash(db, friday.id, ANA, FRI_23H);
    const closed = new Date('2026-12-19T04:50:00.000Z');
    closeCash(db, closeInput(), ANA, closed);
    expect(cashStatus(db, new Date('2026-12-19T05:10:00.000Z')).today).toBe('2026-12-18');
    expect(saturday.businessDate).toBe('2026-12-19');
  });

  it('o caixa de um dia que ainda não chegou não é oferecido, e o de hoje se abre', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10_000 }, ANA, SAT_18H);
    closeCash(db, closeInput(), ANA, SAT_18H);
    expect(cashCurrent(db, FRI_18H)).toMatchObject({
      opening: { businessDate: '2026-12-18', blocked: null },
      reopenable: null,
      todayId: null,
    });
    expect(cashStatus(db, FRI_18H).canReopen).toBe(false);
  });

  it('só até o prazo do aviso (sexta: sábado às 03:00)', () => {
    const { db } = freshAppDatabase();
    const { session } = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    closeCash(db, closeInput(), ANA, FRI_23H);
    expect(getCashReport(db, session.id, SAT_0259)?.canReopen).toBe(true);
    expect(cashCurrent(db, SAT_0259).reopenable?.reopenUntil).toBe(SAT_03H.toISOString());
    expect(getCashReport(db, session.id, SAT_03H)?.canReopen).toBe(false);
    expect(cashCurrent(db, SAT_03H).reopenable).toBeNull();
    expectError(() => reopenCash(db, session.id, ANA, SAT_03H), 'CASH_REOPEN_TOO_LATE');
  });

  it('só o último caixa, e nunca com outro aberto', () => {
    const { db } = freshAppDatabase();
    const first = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H).session;
    closeCash(db, closeInput(), ANA, FRI_23H);
    // Sábado às 02:30, depois do fechamento previsto de sexta: já é o caixa de sábado.
    const second = openCash(
      db,
      { openingFloatCents: 10000 },
      ANA,
      new Date('2026-12-19T05:30:00Z'),
    ).session;
    expect(second.businessDate).toBe('2026-12-19');
    expectError(() => reopenCash(db, first.id, ANA, SAT_0259), 'CASH_ALREADY_OPEN');
    closeCash(db, closeInput(), ANA, SAT_0259);
    expectError(() => reopenCash(db, first.id, ANA, SAT_0259), 'CASH_REOPEN_NOT_LATEST');
    expectError(() => reopenCash(db, second.id + 1, ANA, SAT_0259), 'CASH_NOT_FOUND');
  });
});

describe('aviso de caixa aberto e lista', () => {
  it('aparece no sábado às 03:00 (sexta 02:00 + 60 min)', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    expect(cashStatus(db, SAT_0259).open).toMatchObject({
      businessDate: '2026-12-18',
      deadline: '2026-12-19T06:00:00.000Z',
      overdue: false,
    });
    expect(cashStatus(db, SAT_03H).open?.overdue).toBe(true);
    expect(cashCurrent(db, SAT_03H).open?.overdue).toBe(true);
  });

  it('sem caixa aberto, sem aviso', () => {
    const { db } = freshAppDatabase();
    expect(cashStatus(db, SAT_03H).open).toBeNull();
  });

  it('o dia de hoje da loja: de madrugada, ainda a noite do caixa', () => {
    const { db } = freshAppDatabase();
    const at = (text: string): Date => new Date(`${text}:00-03:00`);
    const today = (text: string): string => cashStatus(db, at(text)).today;
    // Sexta vai até as 02:00 de sábado, com ou sem caixa.
    expect(today('2026-12-19T01:30')).toBe('2026-12-18');
    expect(today('2026-12-19T02:20')).toBe('2026-12-19');
    // Domingo fecha à meia-noite: sem caixa, à 00:06 já é segunda.
    expect(today('2026-12-21T00:06')).toBe('2026-12-21');

    openCash(db, { openingFloatCents: 10_000 }, ANA, at('2026-12-20T18:00'));
    expect(today('2026-12-21T00:06')).toBe('2026-12-20');
    closeCash(db, closeInput(), ANA, at('2026-12-21T00:10'));
    expect(today('2026-12-21T00:20')).toBe('2026-12-20');
    expect(today('2026-12-21T09:00')).toBe('2026-12-21');

    // Quem esquece o caixa aberto não fica com "hoje" parado nele.
    openCash(db, { openingFloatCents: 10_000 }, ANA, at('2026-12-21T18:00'));
    expect(today('2026-12-22T00:30')).toBe('2026-12-21');
    expect(today('2026-12-22T09:00')).toBe('2026-12-22');
    expect(today('2026-12-24T00:30')).toBe('2026-12-24');
  });

  it('o caixa de hoje continua à vista depois do prazo de reabrir', () => {
    const { db } = freshAppDatabase();
    const at = (text: string): Date => new Date(`${text}:00-03:00`);
    const { id } = openCash(db, { openingFloatCents: 10_000 }, ANA, at('2026-12-20T18:00')).session;
    expect(cashCurrent(db, at('2026-12-20T20:00')).todayId).toBe(id);
    expect(cashStatus(db, at('2026-12-20T20:00')).canReopen).toBe(false);
    closeCash(db, closeInput(), ANA, at('2026-12-20T23:56'));
    // Domingo vai até a meia-noite, e dá para reabrir até 01:00.
    expect(cashStatus(db, at('2026-12-21T00:06')).canReopen).toBe(true);
    expect(cashCurrent(db, at('2026-12-21T01:00'))).toMatchObject({
      reopenable: null,
      todayId: id,
      opening: { businessDate: '2026-12-21' },
    });
    expect(cashStatus(db, at('2026-12-21T01:00')).canReopen).toBe(false);
    expect(cashCurrent(db, at('2026-12-21T05:01')).todayId).toBeNull();
  });

  it('lista do mais novo para o mais antigo, por páginas', () => {
    const { db } = freshAppDatabase();
    openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    closeCash(db, closeInput(), ANA, FRI_23H);
    openCash(db, { openingFloatCents: 10000 }, ANA, SAT_18H);
    const all = listCashSessions(db, { limit: 10 });
    expect(all.map((item) => item.businessDate)).toEqual(['2026-12-19', '2026-12-18']);
    expect(all.map((item) => item.status)).toEqual(['open', 'closed']);
    const last = all[0];
    expect(
      listCashSessions(db, { limit: 10, beforeId: last?.id ?? 0 }).map((item) => item.businessDate),
    ).toEqual(['2026-12-18']);
  });
});

describe('loja que fecha cedo', () => {
  it('até a meia-noite ainda dá para reabrir o caixa do dia', () => {
    const { db } = freshAppDatabase();
    const storeHours = DEFAULT_SETTINGS.storeHours.map((day, weekday) =>
      weekday === 5 ? { open: true, opensAt: '18:00', closesAt: '22:00' } : day,
    );
    updateSettings(db, { storeHours }, { ...ANA, role: 'admin' }, FRI_18H);
    const { session } = openCash(db, { openingFloatCents: 10000 }, ANA, FRI_18H);
    closeCash(db, closeInput(), ANA, new Date('2026-12-19T01:10:00.000Z')); // sexta 22:10
    // Sexta 23:10: passou do prazo do aviso (22:00 + 60 min), mas a data do caixa ainda é
    // sexta: sem reabrir, ninguém venderia até a meia-noite.
    const lateFriday = new Date('2026-12-19T02:10:00.000Z');
    expect(cashCurrent(db, lateFriday).opening?.blocked).not.toBeNull();
    expect(getCashReport(db, session.id, lateFriday)?.canReopen).toBe(true);
    // O prazo dito na tela é o de verdade: a meia-noite, e não as 23:00.
    expect(cashCurrent(db, lateFriday).reopenable?.reopenUntil).toBe('2026-12-19T03:00:00.000Z');
    expect(reopenCash(db, session.id, ANA, lateFriday).session.status).toBe('open');
  });
});
