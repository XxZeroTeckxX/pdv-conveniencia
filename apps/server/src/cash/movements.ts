// Sangria e suprimento: valor e motivo obrigatórios, só com o caixa aberto.
// A sangria não tira mais do que deve haver na gaveta. Um lançamento errado é desfeito
// (marcado, nunca apagado) enquanto o caixa está aberto.
import {
  CASH_MOVEMENT_TYPES,
  CASH_REASON_MAX_LENGTH,
  MAX_CASH_AMOUNT_CENTS,
  type CashMovementType,
} from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { requestClientId, requestFingerprint, reusedRequest } from '../request-ids.ts';
import { requireOpenSession } from './sessions.ts';
import { cashSummary, listCashMovements, type CashMovement } from './summary.ts';

export interface CashMovementInput {
  /** Gerado na tela, o mesmo no reenvio. Vazio nos pedidos de antes. */
  clientId?: string | null | undefined;
  type: string;
  amountCents: number;
  reason: string;
}

function validate(input: CashMovementInput): {
  type: CashMovementType;
  amountCents: number;
  reason: string;
} {
  if (!(CASH_MOVEMENT_TYPES as readonly string[]).includes(input.type)) {
    throw new AppError('CASH_MOVEMENT_TYPE_INVALID', 'Escolha retirar ou colocar dinheiro.');
  }
  const amount = input.amountCents;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_CASH_AMOUNT_CENTS) {
    throw new AppError('CASH_AMOUNT_INVALID', 'Informe um valor de R$ 0,01 a R$ 100.000,00.');
  }
  const reason = input.reason.trim();
  if (reason === '') throw new AppError('CASH_REASON_REQUIRED', 'Informe o motivo.');
  if (reason.length > CASH_REASON_MAX_LENGTH) {
    throw new AppError(
      'CASH_REASON_TOO_LONG',
      `O motivo passa de ${String(CASH_REASON_MAX_LENGTH)} caracteres.`,
    );
  }
  return { type: input.type as CashMovementType, amountCents: amount, reason };
}

function findMovement(db: Database, sessionId: number, id: number): CashMovement {
  const movement = listCashMovements(db, sessionId).find((item) => item.id === id);
  if (movement === undefined) throw new Error('Lançamento do caixa não encontrado');
  return movement;
}

export function addCashMovement(
  db: Database,
  input: CashMovementInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): CashMovement {
  const valid = validate(input);
  const clientId = requestClientId(input.clientId, 'CASH_REQUEST_INVALID');
  const hash = requestFingerprint([valid.type, valid.amountCents, valid.reason]);
  return inTransaction(db, () => {
    // Reenvio depois de a resposta se perder: devolve o lançamento já gravado.
    if (clientId !== null) {
      const existing = db
        .prepare('SELECT id, cash_session_id, request_hash FROM cash_movements WHERE client_id = ?')
        .get(clientId) as { id: number; cash_session_id: number; request_hash: string } | undefined;
      if (existing !== undefined) {
        if (existing.request_hash !== hash) {
          throw reusedRequest(
            'CASH_REQUEST_REUSED',
            'Este lançamento já foi registrado com outro conteúdo. Confira os lançamentos do caixa.',
          );
        }
        return findMovement(db, existing.cash_session_id, existing.id);
      }
    }
    const session = requireOpenSession(db);
    if (valid.type === 'withdrawal') {
      const expected = cashSummary(db, session.id).expectedCashCents;
      if (valid.amountCents > expected) {
        throw new AppError('CASH_WITHDRAWAL_TOO_BIG', 'Não há tanto dinheiro na gaveta.', {
          status: 409,
        });
      }
    }
    const id = Number(
      db
        .prepare(
          'INSERT INTO cash_movements (cash_session_id, type, amount_cents, reason, user_id, ' +
            'actor, at, client_id, request_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          session.id,
          valid.type,
          valid.amountCents,
          valid.reason,
          actor.userId,
          actor.name,
          now.toISOString(),
          clientId,
          clientId === null ? null : hash,
        ).lastInsertRowid,
    );
    recordAudit(
      db,
      {
        actor,
        action: valid.type === 'withdrawal' ? 'cash_withdrawal' : 'cash_supply',
        entity: 'cash_movement',
        entityId: id,
        details: {
          cashSessionId: session.id,
          amountCents: valid.amountCents,
          reason: valid.reason,
        },
        ip,
      },
      now,
    );
    return findMovement(db, session.id, id);
  });
}

/**
 * Desfaz uma sangria ou suprimento lançado errado, com o caixa aberto. O que já foi desfeito
 * volta como está: a resposta se perdeu, ou foi noutro aparelho.
 */
export function undoCashMovement(
  db: Database,
  id: number,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): CashMovement {
  return inTransaction(db, () => {
    const row = db
      .prepare(
        'SELECT m.cash_session_id, m.type, m.amount_cents, m.reason, m.reversed_at, s.status ' +
          'FROM cash_movements m JOIN cash_sessions s ON s.id = m.cash_session_id WHERE m.id = ?',
      )
      .get(id) as
      | {
          cash_session_id: number;
          type: CashMovementType;
          amount_cents: number;
          reason: string;
          reversed_at: string | null;
          status: string;
        }
      | undefined;
    if (row === undefined) {
      throw new AppError('CASH_MOVEMENT_NOT_FOUND', 'Lançamento não encontrado.', {
        status: 404,
      });
    }
    if (row.reversed_at !== null) return findMovement(db, row.cash_session_id, id);
    if (row.status !== 'open') {
      throw new AppError(
        'CASH_NOT_OPEN',
        'Só dá para desfazer um lançamento com o caixa dele aberto.',
        { status: 409 },
      );
    }
    if (row.type === 'supply') {
      const expected = cashSummary(db, row.cash_session_id).expectedCashCents;
      if (row.amount_cents > expected) {
        throw new AppError(
          'CASH_UNDO_NEGATIVE',
          'Parte desse dinheiro já foi retirada da gaveta. Desfaça antes a retirada.',
          { status: 409 },
        );
      }
    }
    db.prepare('UPDATE cash_movements SET reversed_at = ?, reversed_by = ? WHERE id = ?').run(
      now.toISOString(),
      actor.name,
      id,
    );
    recordAudit(
      db,
      {
        actor,
        action: 'cash_movement_reversed',
        entity: 'cash_movement',
        entityId: id,
        details: {
          cashSessionId: row.cash_session_id,
          type: row.type,
          amountCents: row.amount_cents,
          reason: row.reason,
        },
        ip,
      },
      now,
    );
    return findMovement(db, row.cash_session_id, id);
  });
}
