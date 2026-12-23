// Sessão de caixa. Abre com o fundo sugerido (o que ficou na
// gaveta no fechamento anterior); fecha com a contagem por cédula, o esperado e a
// conferência de Pix e cartão; o último caixa fechado pode ser reaberto até o prazo do
// aviso. Uma sessão por data do caixa e uma só aberta (o banco também garante).
import {
  businessDateFor,
  CASH_NOTE_MAX_LENGTH,
  CASH_NOTE_VALUES,
  CASH_REOPEN_REASON,
  cashCountTotal,
  cashDeadline,
  cashDifference,
  cashReopenLimit,
  formatBRL,
  formatBusinessDate,
  formatDateTime,
  MAX_CASH_AMOUNT_CENTS,
  shownToday,
  type CashCount,
  type StoreDay,
} from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { readSettings } from '../settings/settings.ts';
import {
  cashSummary,
  listCashMovements,
  listOtherDayReturns,
  type CashMovement,
  type CashSummary,
  type OtherDayReturn,
} from './summary.ts';

/** Formas conferidas no fechamento com a maquininha ou o banco. */
export const CHECKED_METHODS = ['pix', 'debit', 'credit'] as const;
export type CheckedMethod = (typeof CHECKED_METHODS)[number];

export interface CashClosing {
  closedAt: string;
  closedBy: string;
  count: CashCount;
  countedCashCents: number;
  expectedCashCents: number;
  /** Contado − esperado: positivo é sobra; negativo, falta. */
  differenceCents: number;
  leftInDrawerCents: number;
  /** Retirado da gaveta no fechamento: contado − o que ficou. */
  takenOutCents: number;
  /** Totais do sistema no fechamento. */
  totals: Record<CheckedMethod, number>;
  /** O que a maquininha ou o banco mostrou; `null` = não conferido. */
  checked: Record<CheckedMethod, number | null>;
  note: string | null;
}

export interface CashSession {
  id: number;
  businessDate: string;
  status: 'open' | 'closed';
  openedAt: string;
  openedBy: string;
  openingFloatCents: number;
  /** O que ficou na gaveta no fechamento anterior; `null` no primeiro caixa. */
  suggestedFloatCents: number | null;
  reopenCount: number;
  /** Fechamento previsto + margem: a hora do aviso de caixa aberto. */
  deadline: string;
  /** Até quando dá para reabrir, depois de fechado. */
  reopenUntil: string;
  closing: CashClosing | null;
}

export interface CashReport {
  session: CashSession;
  summary: CashSummary;
  movements: CashMovement[];
  otherDayReturns: OtherDayReturn[];
  /** Aberto além do fechamento previsto mais a margem. */
  overdue: boolean;
  canReopen: boolean;
}

export interface CashCurrent {
  /** O caixa aberto, com as contas e os lançamentos. */
  open: CashReport | null;
  /** Sem caixa aberto: a data do caixa que abriria agora e o fundo sugerido. */
  opening: {
    businessDate: string;
    suggestedFloatCents: number | null;
    /** Por que não dá para abrir (o caixa da data já foi usado), ou `null`. */
    blocked: string | null;
  } | null;
  /** O caixa fechado que ainda pode ser reaberto: o de hoje ou o da noite que acabou. */
  reopenable: CashSession | null;
  /** O caixa do dia que as telas chamam de hoje, se já houve um. */
  todayId: number | null;
}

export interface CashStatus {
  open: {
    id: number;
    businessDate: string;
    openedAt: string;
    openedBy: string;
    deadline: string;
    overdue: boolean;
  } | null;
  /** O "hoje" das telas, pelo relógio do servidor: de madrugada, ainda a noite do caixa. */
  today: string;
  /** Fechado, e vender mais é reabrir (não abrir o do dia seguinte). */
  canReopen: boolean;
}

/** O caixa e a conta que a tela mostrou antes de fechar. */
export interface SeenCash {
  sessionId: number;
  reopenCount: number;
  expectedCashCents: number;
  totals: Record<CheckedMethod, number>;
}

export interface CloseCashInput {
  count: CashCount;
  leftInDrawerCents: number;
  checked: Record<CheckedMethod, number | null>;
  note: string | null;
  /** Vazio nos pedidos de antes: fecha o que estiver aberto, sem conferir. */
  seen?: SeenCash | undefined;
}

interface Rules {
  storeHours: readonly StoreDay[];
  warningMinutes: number;
}

function rulesOf(db: Database): Rules {
  const settings = readSettings(db);
  return { storeHours: settings.storeHours, warningMinutes: settings.openCashWarningMinutes };
}

interface SessionRow {
  id: number;
  business_date: string;
  status: 'open' | 'closed';
  opened_at: string;
  opened_by: string;
  opening_float_cents: number;
  suggested_float_cents: number | null;
  reopen_count: number;
  closed_at: string | null;
  closed_by: string | null;
  cash_count: string | null;
  counted_cash_cents: number | null;
  expected_cash_cents: number | null;
  left_in_drawer_cents: number | null;
  pix_total_cents: number | null;
  debit_total_cents: number | null;
  credit_total_cents: number | null;
  pix_checked_cents: number | null;
  debit_checked_cents: number | null;
  credit_checked_cents: number | null;
  note: string | null;
}

const SESSION_COLUMNS =
  'id, business_date, status, opened_at, opened_by, opening_float_cents, ' +
  'suggested_float_cents, reopen_count, closed_at, closed_by, cash_count, ' +
  'counted_cash_cents, expected_cash_cents, left_in_drawer_cents, pix_total_cents, ' +
  'debit_total_cents, credit_total_cents, pix_checked_cents, debit_checked_cents, ' +
  'credit_checked_cents, note';

function deadlineOf(businessDate: string, rules: Rules): Date {
  return cashDeadline(businessDate, rules.storeHours, rules.warningMinutes);
}

function reopenLimitOf(businessDate: string, rules: Rules): Date {
  return cashReopenLimit(businessDate, rules.storeHours, rules.warningMinutes);
}

function closingOf(row: SessionRow): CashClosing | null {
  if (row.status !== 'closed') return null;
  const counted = row.counted_cash_cents ?? 0;
  const expected = row.expected_cash_cents ?? 0;
  const left = row.left_in_drawer_cents ?? 0;
  return {
    closedAt: row.closed_at ?? '',
    closedBy: row.closed_by ?? '',
    count: JSON.parse(row.cash_count ?? '{"notes":{},"coinsCents":0}') as CashCount,
    countedCashCents: counted,
    expectedCashCents: expected,
    differenceCents: cashDifference(counted, expected).cents,
    leftInDrawerCents: left,
    takenOutCents: counted - left,
    totals: {
      pix: row.pix_total_cents ?? 0,
      debit: row.debit_total_cents ?? 0,
      credit: row.credit_total_cents ?? 0,
    },
    checked: {
      pix: row.pix_checked_cents,
      debit: row.debit_checked_cents,
      credit: row.credit_checked_cents,
    },
    note: row.note,
  };
}

function toSession(row: SessionRow, rules: Rules): CashSession {
  return {
    id: row.id,
    businessDate: row.business_date,
    status: row.status,
    openedAt: row.opened_at,
    openedBy: row.opened_by,
    openingFloatCents: row.opening_float_cents,
    suggestedFloatCents: row.suggested_float_cents,
    reopenCount: row.reopen_count,
    deadline: deadlineOf(row.business_date, rules).toISOString(),
    reopenUntil: reopenLimitOf(row.business_date, rules).toISOString(),
    closing: closingOf(row),
  };
}

function sessionRow(db: Database, id: number): SessionRow | undefined {
  return db.prepare(`SELECT ${SESSION_COLUMNS} FROM cash_sessions WHERE id = ?`).get(id) as
    SessionRow | undefined;
}

function openRow(db: Database): SessionRow | undefined {
  return db.prepare(`SELECT ${SESSION_COLUMNS} FROM cash_sessions WHERE status = 'open'`).get() as
    SessionRow | undefined;
}

function latestRow(db: Database): SessionRow | undefined {
  return db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM cash_sessions ORDER BY id DESC LIMIT 1`)
    .get() as SessionRow | undefined;
}

/**
 * O último caixa fechado até agora, pela hora. O de número maior pode ser de um dia que ainda
 * não chegou, aberto com o relógio adiantado.
 */
function lastClosedRow(db: Database, now: Date): SessionRow | undefined {
  return db
    .prepare(
      `SELECT ${SESSION_COLUMNS} FROM cash_sessions WHERE closed_at <= ? ` +
        'ORDER BY closed_at DESC LIMIT 1',
    )
    .get(now.toISOString()) as SessionRow | undefined;
}

function rowOfDate(db: Database, businessDate: string): SessionRow | undefined {
  return db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM cash_sessions WHERE business_date = ?`)
    .get(businessDate) as SessionRow | undefined;
}

/** O que ficou na gaveta no último fechamento: a sugestão de fundo da próxima abertura. */
function suggestedFloat(db: Database): number | null {
  const row = db
    .prepare(
      "SELECT left_in_drawer_cents FROM cash_sessions WHERE status = 'closed' ORDER BY id DESC LIMIT 1",
    )
    .get() as { left_in_drawer_cents: number } | undefined;
  return row?.left_in_drawer_cents ?? null;
}

/**
 * Dá para reabrir até o prazo do aviso (fechamento previsto + margem) ou enquanto a data do
 * caixa de agora ainda for a dele: numa loja que fecha cedo (ex.: 22:00 com 60 min),
 * entre o prazo e a meia-noite não dava para reabrir nem abrir caixa, e ninguém vendia.
 */
function withinReopenWindow(row: SessionRow, rules: Rules, now: Date): boolean {
  return now.getTime() < reopenLimitOf(row.business_date, rules).getTime();
}

/**
 * O último caixa ou o da data de agora. Com o relógio adiantado uma vez, o caixa de
 * hoje já existe e não é o último: sem poder reabri-lo, a loja não vendia o dia inteiro.
 */
function isLatestOrToday(db: Database, row: SessionRow, rules: Rules, now: Date): boolean {
  return (
    latestRow(db)?.id === row.id || businessDateFor(now, rules.storeHours) === row.business_date
  );
}

/** Fechado, o último ou o de hoje, sem outro aberto, e dentro do prazo de reabrir. */
function isReopenable(db: Database, row: SessionRow, rules: Rules, now: Date): boolean {
  return (
    row.status === 'closed' &&
    openRow(db) === undefined &&
    withinReopenWindow(row, rules, now) &&
    isLatestOrToday(db, row, rules, now)
  );
}

/**
 * O caixa que a tela oferece reabrir: o da data de agora ou, de madrugada, o da noite que
 * acabou. Nunca o de um dia que ainda não chegou: as vendas de hoje cairiam nele.
 */
function reopenableRow(db: Database, rules: Rules, now: Date): SessionRow | undefined {
  const businessDate = businessDateFor(now, rules.storeHours);
  return [rowOfDate(db, businessDate), latestRow(db)].find(
    (row) =>
      row !== undefined && row.business_date <= businessDate && isReopenable(db, row, rules, now),
  );
}

/** O dia que as telas chamam de hoje. */
function todayFor(db: Database, rules: Rules, now: Date): string {
  const last = openRow(db) ?? lastClosedRow(db, now);
  return shownToday(now, rules.storeHours, last?.business_date ?? null);
}

function report(db: Database, row: SessionRow, rules: Rules, now: Date): CashReport {
  const session = toSession(row, rules);
  return {
    session,
    summary: cashSummary(db, row.id),
    movements: listCashMovements(db, row.id),
    otherDayReturns: listOtherDayReturns(db, row.id),
    overdue: row.status === 'open' && now.getTime() >= new Date(session.deadline).getTime(),
    canReopen: isReopenable(db, row, rules, now),
  };
}

function usedDateMessage(businessDate: string): string {
  return (
    `O caixa de ${formatBusinessDate(businessDate)} já foi aberto e fechado. ` +
    'Para vender de novo nessa data, reabra-o.'
  );
}

/** Situação do caixa para a tela Caixa. */
export function cashCurrent(db: Database, now: Date): CashCurrent {
  const rules = rulesOf(db);
  const open = openRow(db);
  const todayId = rowOfDate(db, todayFor(db, rules, now))?.id ?? null;
  if (open !== undefined)
    return { open: report(db, open, rules, now), opening: null, reopenable: null, todayId };
  const businessDate = businessDateFor(now, rules.storeHours);
  const used = rowOfDate(db, businessDate);
  const reopenable = reopenableRow(db, rules, now);
  return {
    open: null,
    opening: {
      businessDate,
      suggestedFloatCents: suggestedFloat(db),
      blocked: used === undefined ? null : usedDateMessage(businessDate),
    },
    reopenable: reopenable === undefined ? null : toSession(reopenable, rules),
    todayId,
  };
}

/** O caixa aberto, se passou da hora, e que dia é hoje para a loja: para todas as telas. */
export function cashStatus(db: Database, now: Date): CashStatus {
  const rules = rulesOf(db);
  const row = openRow(db);
  const today = todayFor(db, rules, now);
  if (row === undefined) {
    return { open: null, today, canReopen: reopenableRow(db, rules, now) !== undefined };
  }
  const deadline = deadlineOf(row.business_date, rules);
  return {
    open: {
      id: row.id,
      businessDate: row.business_date,
      openedAt: row.opened_at,
      openedBy: row.opened_by,
      deadline: deadline.toISOString(),
      overdue: now.getTime() >= deadline.getTime(),
    },
    today,
    canReopen: false,
  };
}

export function getCashReport(db: Database, id: number, now: Date): CashReport | null {
  const row = sessionRow(db, id);
  return row === undefined ? null : report(db, row, rulesOf(db), now);
}

/** Do mais novo para o mais antigo. */
export function listCashSessions(
  db: Database,
  query: { beforeId?: number | undefined; limit: number },
): CashSession[] {
  const rules = rulesOf(db);
  const rows = db
    .prepare(`SELECT ${SESSION_COLUMNS} FROM cash_sessions WHERE id < ? ORDER BY id DESC LIMIT ?`)
    .all(query.beforeId ?? Number.MAX_SAFE_INTEGER, query.limit) as unknown as SessionRow[];
  return rows.map((row) => toSession(row, rules));
}

function cashAmount(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_CASH_AMOUNT_CENTS) {
    throw new AppError(
      'CASH_AMOUNT_INVALID',
      `${what}: informe um valor de R$ 0,00 a R$ 100.000,00.`,
    );
  }
  return value;
}

/**
 * O total do Pix ou do cartão que a maquininha ou o banco mostrou. Negativo quando os estornos
 * do dia passam das vendas: devolver no Pix uma venda de outro dia.
 */
function checkedAmount(value: number): number {
  if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_CASH_AMOUNT_CENTS) {
    throw new AppError(
      'CASH_AMOUNT_INVALID',
      'Pix e cartão: informe um valor de até R$ 100.000,00.',
    );
  }
  return value;
}

function notOpen(): AppError {
  return new AppError('CASH_NOT_OPEN', 'O caixa está fechado. Abra o caixa em Caixa › Hoje.', {
    status: 409,
  });
}

export function openCash(
  db: Database,
  input: { openingFloatCents: number },
  actor: Actor,
  now: Date,
  ip: string | null = null,
): CashReport {
  const openingFloatCents = cashAmount(input.openingFloatCents, 'Troco inicial');
  return inTransaction(db, () => {
    if (openRow(db) !== undefined) {
      throw new AppError('CASH_ALREADY_OPEN', 'Já existe um caixa aberto.', { status: 409 });
    }
    const rules = rulesOf(db);
    const businessDate = businessDateFor(now, rules.storeHours);
    if (rowOfDate(db, businessDate) !== undefined) {
      throw new AppError('CASH_DATE_USED', usedDateMessage(businessDate), { status: 409 });
    }
    const suggestedFloatCents = suggestedFloat(db);
    const id = Number(
      db
        .prepare(
          'INSERT INTO cash_sessions (business_date, status, opened_at, opened_by_user_id, ' +
            "opened_by, opening_float_cents, suggested_float_cents) VALUES (?, 'open', ?, ?, ?, ?, ?)",
        )
        .run(
          businessDate,
          now.toISOString(),
          actor.userId,
          actor.name,
          openingFloatCents,
          suggestedFloatCents,
        ).lastInsertRowid,
    );
    recordAudit(
      db,
      {
        actor,
        action: 'cash_opened',
        entity: 'cash_session',
        entityId: id,
        details: { businessDate, openingFloatCents, suggestedFloatCents },
        ip,
      },
      now,
    );
    const row = sessionRow(db, id);
    if (row === undefined) throw new Error('Caixa recém-aberto não encontrado');
    return report(db, row, rules, now);
  });
}

export interface OpeningCorrection {
  openingFloatCents: number;
  /** O valor que a tela mostrava: outro computador pode ter corrigido antes. */
  fromCents: number;
}

/**
 * Corrige o troco inicial digitado errado, com o caixa aberto. "12000", que na maquininha
 * são R$ 120,00, abria com R$ 12.000,00, e a única saída era uma retirada de mentira.
 */
export function correctOpeningFloat(
  db: Database,
  id: number,
  input: OpeningCorrection,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): CashReport {
  const openingFloatCents = cashAmount(input.openingFloatCents, 'Troco inicial');
  return inTransaction(db, () => {
    const row = sessionRow(db, id);
    if (row === undefined) {
      throw new AppError('CASH_NOT_FOUND', 'Caixa não encontrado.', { status: 404 });
    }
    if (row.status !== 'open') {
      throw new AppError(
        'CASH_NOT_OPEN',
        'Só dá para corrigir o troco inicial com o caixa dele aberto.',
        { status: 409 },
      );
    }
    const rules = rulesOf(db);
    const previousCents = row.opening_float_cents;
    // Já corrigido: a resposta se perdeu, ou foi noutro aparelho. É o que a pessoa quer.
    if (previousCents === openingFloatCents) return report(db, row, rules, now);
    if (previousCents !== input.fromCents) {
      throw new AppError(
        'CASH_OPENING_CHANGED',
        `O troco inicial já foi corrigido para ${formatBRL(previousCents)}. Confira antes de mudar.`,
        { status: 409 },
      );
    }
    const change = openingFloatCents - previousCents;
    if (change < 0 && cashSummary(db, id).expectedCashCents + change < 0) {
      throw new AppError(
        'CASH_OPENING_TOO_SMALL',
        'Com esse troco, teria saído mais dinheiro da gaveta do que havia nela. Confira o valor ' +
          'e o que foi retirado.',
        { status: 409 },
      );
    }
    db.prepare('UPDATE cash_sessions SET opening_float_cents = ? WHERE id = ?').run(
      openingFloatCents,
      id,
    );
    recordAudit(
      db,
      {
        actor,
        action: 'cash_opening_corrected',
        entity: 'cash_session',
        entityId: id,
        details: { businessDate: row.business_date, previousCents, openingFloatCents },
        ip,
      },
      now,
    );
    const corrected = sessionRow(db, id);
    if (corrected === undefined) throw new Error('Caixa corrigido não encontrado');
    return report(db, corrected, rules, now);
  });
}

function normalizeCount(count: CashCount): { count: CashCount; totalCents: number } {
  let totalCents: number;
  try {
    totalCents = cashCountTotal(count);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new AppError('CASH_COUNT_INVALID', `Contagem inválida: ${message}.`);
  }
  const notes = Object.fromEntries(
    CASH_NOTE_VALUES.map((value) => [String(value), count.notes[String(value)] ?? 0]),
  );
  return { count: { notes, coinsCents: count.coinsCents }, totalCents };
}

function cleanNote(note: string | null): string | null {
  const text = note?.trim() ?? '';
  if (text.length > CASH_NOTE_MAX_LENGTH) {
    throw new AppError(
      'CASH_NOTE_TOO_LONG',
      `A observação passa de ${String(CASH_NOTE_MAX_LENGTH)} caracteres.`,
    );
  }
  return text === '' ? null : text;
}

/** O fechamento gravado é este mesmo? A resposta se perdeu, e a pessoa tentou de novo. */
function sameClosing(
  row: SessionRow,
  closing: { count: CashCount; leftInDrawerCents: number; note: string | null } & Pick<
    CloseCashInput,
    'checked'
  >,
): boolean {
  return (
    row.cash_count === JSON.stringify(closing.count) &&
    row.left_in_drawer_cents === closing.leftInDrawerCents &&
    row.pix_checked_cents === closing.checked.pix &&
    row.debit_checked_cents === closing.checked.debit &&
    row.credit_checked_cents === closing.checked.credit &&
    row.note === closing.note
  );
}

/** A conta do caixa ainda é a que a pessoa viu? */
function sameAccount(row: SessionRow, summary: CashSummary, seen: SeenCash): boolean {
  return (
    row.reopen_count === seen.reopenCount &&
    summary.expectedCashCents === seen.expectedCashCents &&
    CHECKED_METHODS.every((method) => summary.netByMethod[method] === seen.totals[method])
  );
}

/**
 * Fecha o caixa aberto. Com `seen`, só fecha o caixa que a tela mostrou, com a conta que ela
 * mostrou: uma tela parada desde ontem fechava o caixa de hoje com a contagem de ontem,
 * e uma venda de outro aparelho no meio virava falta, sem aviso.
 */
export function closeCash(
  db: Database,
  input: CloseCashInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): CashReport {
  const { count, totalCents } = normalizeCount(input.count);
  const left = cashAmount(input.leftInDrawerCents, 'Fica na gaveta');
  if (left > totalCents) {
    throw new AppError(
      'CASH_LEFT_TOO_BIG',
      'O que fica na gaveta não pode passar do dinheiro contado.',
    );
  }
  const checked = Object.fromEntries(
    CHECKED_METHODS.map((method) => {
      const value = input.checked[method];
      return [method, value === null ? null : checkedAmount(value)];
    }),
  ) as Record<CheckedMethod, number | null>;
  const note = cleanNote(input.note);
  const { seen } = input;
  return inTransaction(db, () => {
    const shown = seen === undefined ? undefined : sessionRow(db, seen.sessionId);
    if (shown?.status === 'closed') {
      if (
        shown.reopen_count === seen?.reopenCount &&
        sameClosing(shown, { count, leftInDrawerCents: left, checked, note })
      ) {
        return report(db, shown, rulesOf(db), now);
      }
      throw new AppError(
        'CASH_SESSION_CLOSED',
        `O caixa de ${formatBusinessDate(shown.business_date)} já foi fechado.`,
        { status: 409, details: { sessionId: shown.id } },
      );
    }
    const open = openRow(db);
    if (open === undefined) throw notOpen();
    const summary = cashSummary(db, open.id);
    if (seen !== undefined && (shown === undefined || !sameAccount(open, summary, seen))) {
      throw new AppError(
        'CASH_CHANGED',
        'O caixa mudou enquanto você conferia. A conta da tela já é a de agora: confira-a e feche.',
        { status: 409, details: { report: report(db, open, rulesOf(db), now) } },
      );
    }
    db.prepare(
      "UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by_user_id = ?, " +
        'closed_by = ?, cash_count = ?, counted_cash_cents = ?, expected_cash_cents = ?, ' +
        'left_in_drawer_cents = ?, pix_total_cents = ?, debit_total_cents = ?, ' +
        'credit_total_cents = ?, pix_checked_cents = ?, debit_checked_cents = ?, ' +
        'credit_checked_cents = ?, note = ? WHERE id = ?',
    ).run(
      now.toISOString(),
      actor.userId,
      actor.name,
      JSON.stringify(count),
      totalCents,
      summary.expectedCashCents,
      left,
      summary.netByMethod.pix,
      summary.netByMethod.debit,
      summary.netByMethod.credit,
      checked.pix,
      checked.debit,
      checked.credit,
      note,
      open.id,
    );
    recordAudit(
      db,
      {
        actor,
        action: 'cash_closed',
        entity: 'cash_session',
        entityId: open.id,
        details: {
          businessDate: open.business_date,
          countedCashCents: totalCents,
          expectedCashCents: summary.expectedCashCents,
          differenceCents: cashDifference(totalCents, summary.expectedCashCents).cents,
          leftInDrawerCents: left,
          checked,
        },
        ip,
      },
      now,
    );
    const row = sessionRow(db, open.id);
    if (row === undefined) throw new Error('Caixa recém-fechado não encontrado');
    return report(db, row, rulesOf(db), now);
  });
}

/** Quanto a última reabertura deste caixa lançou como tirado da gaveta. */
function lastReopenWithdrawal(db: Database, id: number): number {
  const row = db
    .prepare(
      "SELECT json_extract(details, '$.withdrawalCents') AS cents FROM audit_log " +
        "WHERE action = 'cash_reopened' AND entity = 'cash_session' AND entity_id = ? " +
        'ORDER BY id DESC LIMIT 1',
    )
    .get(String(id)) as { cents: number | null } | undefined;
  return row?.cents ?? 0;
}

/** Já reaberto, com outra resposta sobre o dinheiro: a segunda era ignorada, calada. */
function reopenedOtherwise(askedCents: number, recordedCents: number): AppError {
  const text =
    recordedCents === 0
      ? `O caixa já foi reaberto, sem contar ${formatBRL(askedCents)} como tirados da gaveta. ` +
        'Se esse dinheiro saiu, use Retirar dinheiro.'
      : `O caixa já foi reaberto, contando ${formatBRL(recordedCents)} como tirados da gaveta. ` +
        'Se não foi isso, use Desfazer nessa retirada.';
  return new AppError('CASH_REOPENED_OTHERWISE', text, { status: 409 });
}

export interface ReopenAnswer {
  /** O dinheiro está na gaveta, e nada saiu dela. */
  takenOutBack?: boolean | undefined;
  /** Quanto saiu de verdade: com a contagem errada, não é o que o fechamento dizia. */
  takenOutCents?: number | undefined;
}

/**
 * Reabre o caixa fechado. O fechamento sai do caixa e fica na auditoria. O que
 * foi tirado da gaveta no fechamento vira uma sangria, para o esperado continuar igual ao que
 * há na gaveta: o valor do fechamento, se a tela não disser outro.
 */
export function reopenCash(
  db: Database,
  id: number,
  actor: Actor,
  now: Date,
  ip: string | null = null,
  answer: ReopenAnswer = {},
): CashReport {
  const askedCents =
    answer.takenOutCents === undefined
      ? answer.takenOutBack === true
        ? 0
        : null
      : cashAmount(answer.takenOutCents, 'Dinheiro tirado da gaveta');
  return inTransaction(db, () => {
    const row = sessionRow(db, id);
    if (row === undefined) {
      throw new AppError('CASH_NOT_FOUND', 'Caixa não encontrado.', { status: 404 });
    }
    const rules = rulesOf(db);
    // Já reaberto: a resposta se perdeu, ou foi noutro aparelho. É o que a pessoa quer.
    if (row.status === 'open') {
      const recordedCents = lastReopenWithdrawal(db, id);
      if (askedCents !== null && row.reopen_count > 0 && askedCents !== recordedCents) {
        throw reopenedOtherwise(askedCents, recordedCents);
      }
      return report(db, row, rules, now);
    }
    if (openRow(db) !== undefined) {
      throw new AppError('CASH_ALREADY_OPEN', 'Já existe um caixa aberto.', { status: 409 });
    }
    if (!isLatestOrToday(db, row, rules, now)) {
      throw new AppError('CASH_REOPEN_NOT_LATEST', 'Só o último caixa pode ser reaberto.', {
        status: 409,
      });
    }
    if (!withinReopenWindow(row, rules, now)) {
      const limit = reopenLimitOf(row.business_date, rules);
      throw new AppError(
        'CASH_REOPEN_TOO_LATE',
        `O caixa de ${formatBusinessDate(row.business_date)} só podia ser reaberto até ` +
          `${formatDateTime(limit.toISOString())}. Abra o caixa de hoje.`,
        { status: 409 },
      );
    }
    const previous = closingOf(row);
    db.prepare(
      "UPDATE cash_sessions SET status = 'open', reopen_count = reopen_count + 1, " +
        'closed_at = NULL, closed_by_user_id = NULL, closed_by = NULL, cash_count = NULL, ' +
        'counted_cash_cents = NULL, expected_cash_cents = NULL, left_in_drawer_cents = NULL, ' +
        'pix_total_cents = NULL, debit_total_cents = NULL, credit_total_cents = NULL, ' +
        'pix_checked_cents = NULL, debit_checked_cents = NULL, credit_checked_cents = NULL, ' +
        'note = NULL WHERE id = ?',
    ).run(id);
    const withdrawalCents = askedCents ?? previous?.takenOutCents ?? 0;
    if (withdrawalCents > 0) {
      db.prepare(
        'INSERT INTO cash_movements (cash_session_id, type, amount_cents, reason, user_id, actor, at) ' +
          "VALUES (?, 'withdrawal', ?, ?, ?, ?, ?)",
      ).run(id, withdrawalCents, CASH_REOPEN_REASON, actor.userId, actor.name, now.toISOString());
    }
    recordAudit(
      db,
      {
        actor,
        action: 'cash_reopened',
        entity: 'cash_session',
        entityId: id,
        details: {
          businessDate: row.business_date,
          previousClosing: previous,
          withdrawalCents,
        },
        ip,
      },
      now,
    );
    const reopened = sessionRow(db, id);
    if (reopened === undefined) throw new Error('Caixa reaberto não encontrado');
    return report(db, reopened, rules, now);
  });
}

/** O caixa aberto (para lançar sangria e suprimento), ou erro. */
export function requireOpenSession(db: Database): { id: number; businessDate: string } {
  const row = openRow(db);
  if (row === undefined) throw notOpen();
  return { id: row.id, businessDate: row.business_date };
}
