// Peças das telas do caixa (hoje e dias anteriores): quanto foi vendido por forma, o
// dinheiro retirado e colocado na gaveta, as vendas do caixa e a janela de reabrir.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  CASH_MOVEMENT_TYPE_LABELS,
  formatBRL,
  formatCentsNumber,
  parseBRL,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  sumCents,
} from '@pdv/domain';
import { apiSend, errorText, isRefusal, type ApiError } from '../../api/client.ts';
import type { CashMovement, CashReport, CashSession, CashSummary } from '../../api/types.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorMessage } from '../../components/Message.tsx';
import { MoreButton } from '../../components/MoreButton.tsx';
import { SalesTable } from '../../components/SalesTable.tsx';
import { selectOnFocus } from '../../components/select-on-focus.ts';
import { differenceColor, differenceText, spansDays } from '../../logic/cash-form.ts';
import { amount, count, dayAndTime, shortDay, timeOf } from '../../logic/text.ts';
import { useSingleUser } from '../../session/SessionContext.tsx';
import { useSalesList } from '../sale/useSalesList.ts';

/** O vendido do caixa, já sem o que foi devolvido. */
export function soldCents(summary: CashSummary): number {
  return sumCents(PAYMENT_METHODS.map((method) => summary.netByMethod[method]));
}

/** "R$ 642,50" grande, do bloco amarelo. */
export function BigPrice({ cents, medium = false }: { cents: number; medium?: boolean }) {
  return (
    <p className={medium ? 'price medium' : 'price'}>
      {cents < 0 && '−'}
      <small>R$</small>
      {formatCentsNumber(Math.abs(cents))}
    </p>
  );
}

/** "Certo", "Sobrou R$ 0,50" ou "Faltou R$ 1,00", com a cor de cada um. */
export function DifferenceBadge({ cents }: { cents: number }) {
  return <span className={`badge ${differenceColor(cents)}`}>{differenceText(cents)}</span>;
}

/** Bloco amarelo: o vendido e quanto entrou em cada forma. */
export function SoldCard({ label, summary }: { label: string; summary: CashSummary }) {
  return (
    <section className="tag" aria-label={label}>
      <p>{label}</p>
      <BigPrice cents={soldCents(summary)} medium />
      <p className="soft sold-note">
        {count(summary.salesCount, 'venda', 'vendas')}
        {summary.refundsTotalCents > 0 &&
          ` · já sem ${formatBRL(summary.refundsTotalCents)} devolvidos`}
      </p>
      {PAYMENT_METHODS.map((method) => (
        <div className="kv" key={method}>
          <span>{PAYMENT_METHOD_LABELS[method]}</span>
          <strong>{amount(summary.netByMethod[method])}</strong>
        </div>
      ))}
    </section>
  );
}

/** "às 19:42", ou com o dia, no caixa que ficou aberto mais de uma noite. */
function atText(time: string, withDay: boolean): string {
  return withDay ? `em ${dayAndTime(time)}` : `às ${timeOf(time)}`;
}

/** Dinheiro que saiu e entrou na gaveta fora das vendas; `onUndo` só com o caixa aberto. */
export function MovementsList({
  report,
  onUndo,
}: {
  report: CashReport;
  onUndo?: (movement: CashMovement) => void;
}) {
  const singleUser = useSingleUser();
  const withDay = spansDays(report);
  return (
    <>
      {report.movements.map((movement) => (
        <div
          className={`kv${movement.reversedAt === null ? '' : ' undone'}`}
          key={movement.id}
          aria-label={`${CASH_MOVEMENT_TYPE_LABELS[movement.type]}: ${movement.reason}`}
        >
          <span>
            {CASH_MOVEMENT_TYPE_LABELS[movement.type]} {atText(movement.at, withDay)}
            <small>
              {movement.reason}
              {!singleUser && ` · ${movement.actor}`}
            </small>
            {movement.reversedAt !== null ? (
              <small>
                Desfeito {atText(movement.reversedAt, withDay)}
                {!singleUser && ` por ${movement.reversedBy ?? '—'}`}
              </small>
            ) : (
              onUndo !== undefined && (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    onUndo(movement);
                  }}
                >
                  Desfazer
                </button>
              )
            )}
          </span>
          <strong>
            {movement.type === 'withdrawal' ? '−' : '+'}
            {amount(movement.amountCents)}
          </strong>
        </div>
      ))}
    </>
  );
}

/** Devoluções de vendas de outros dias: sem elas, nada explicava o que saiu daqui. */
export function OtherDayReturns({ report }: { report: CashReport }) {
  const singleUser = useSingleUser();
  const { otherDayReturns: returns } = report;
  if (returns.length === 0) return null;
  const withDay = spansDays(report);
  return (
    <section className="card" aria-labelledby="other-day-returns">
      <h2 id="other-day-returns">Devolvido de vendas de outros dias</h2>
      {returns.map((back) => (
        <div className="kv" key={back.id}>
          <span>
            <Link to={`/vendas/${String(back.saleId)}`}>Venda nº {back.saleId}</Link> de{' '}
            {shortDay(back.saleBusinessDate).toLowerCase()}
            <small>
              {withDay ? dayAndTime(back.at) : timeOf(back.at)} ·{' '}
              {back.kind === 'cancellation' ? 'Cancelada' : 'Devolução'}
              {back.refunds.map((refund) => ` · ${PAYMENT_METHOD_LABELS[refund.method]}`).join('')}
              {!singleUser && ` · ${back.actor}`}
            </small>
          </span>
          <strong>{amount(-back.refundCents)}</strong>
        </div>
      ))}
    </section>
  );
}

/**
 * As vendas do caixa, da mais nova para a mais antiga. A lista anda junto com a conta: a cada
 * `report` novo, busca de novo. Antes o total mudava ao lado de uma lista velha.
 */
export function SessionSales({ report }: { report: CashReport }) {
  const { session } = report;
  const {
    items: sales,
    more,
    error,
    refresh,
  } = useSalesList(`cashSessionId=${String(session.id)}`);
  const shown = useRef(report);
  useEffect(() => {
    if (shown.current === report) return;
    shown.current = report;
    refresh();
  }, [report, refresh]);
  return (
    <section className="card" aria-labelledby="session-sales">
      <h2 id="session-sales">Vendas</h2>
      <ErrorMessage text={error} />
      {sales?.length === 0 && <p className="soft">Nenhuma venda ainda.</p>}
      {sales !== null && sales.length > 0 && (
        <SalesTable sales={sales} day={spansDays(report) ? 'calendar' : undefined} />
      )}
      <MoreButton onMore={more} />
    </section>
  );
}

/**
 * Confirma a reabertura do caixa fechado. O que foi tirado ao fechar conta como
 * retirado, a não ser que esteja na gaveta: na contagem errada, ele nunca saiu, e a conta do
 * caixa ficava negativa. Só a pessoa sabe: a tela pergunta, e também quanto saiu, que
 * na contagem errada não é o que o fechamento dizia.
 */
export function ReopenDialog({
  session,
  onDone,
  onRefused,
  onCancel,
}: {
  session: CashSession;
  onDone: () => void;
  /** O caixa já não está como a tela mostra. */
  onRefused: (refusal: ApiError) => void;
  /** `unanswered`: o pedido foi, e ninguém sabe se valeu. */
  onCancel: (unanswered: boolean) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  const [takenOutBack, setTakenOutBack] = useState<boolean | null>(null);
  const takenOut = session.closing?.takenOutCents ?? 0;
  const difference = session.closing?.differenceCents ?? 0;
  const [left, setLeft] = useState(() => formatCentsNumber(takenOut));
  const confirm = (): void => {
    if (sending) return;
    if (takenOut > 0 && takenOutBack === null) {
      setError('Diga onde está o dinheiro.');
      return;
    }
    const takenOutCents = takenOutBack === false ? parseBRL(left) : 0;
    if (takenOutCents === null) {
      setError('Digite quanto saiu da gaveta. Ex.: 50,00.');
      return;
    }
    setSending(true);
    setError(null);
    const body = takenOut > 0 ? { takenOutCents } : {};
    apiSend('POST', `/api/cash/sessions/${String(session.id)}/reopen`, body)
      .then(() => {
        onDone();
      })
      .catch((reason: unknown) => {
        setSending(false);
        setError(errorText(reason, 'Não consegui reabrir o caixa.'));
        if (isRefusal(reason)) onRefused(reason);
        else setUnanswered(true);
      });
  };
  const choice = (back: boolean, label: string, explanation: string) => (
    <label className="inline">
      <input
        type="radio"
        name="taken-out"
        checked={takenOutBack === back}
        disabled={sending}
        onChange={() => {
          setTakenOutBack(back);
          setError(null);
        }}
      />
      <span>
        {label} <small className="soft">{explanation}</small>
      </span>
    </label>
  );
  return (
    <Dialog
      title="Reabrir o caixa?"
      busy={sending}
      error={error}
      actions={
        <button type="submit" className="primary" disabled={sending}>
          {sending ? 'Reabrindo…' : 'Reabrir o caixa'}
        </button>
      }
      onClose={() => {
        onCancel(unanswered);
      }}
      onSubmit={confirm}
    >
      <p>
        O caixa de {shortDay(session.businessDate).toLowerCase()} volta a ficar aberto. Depois,
        conte a gaveta e feche de novo.
      </p>
      {takenOut > 0 && (
        <fieldset className="fees-box">
          <legend>
            Ao fechar, a conta era tirar {formatBRL(takenOut)} da gaveta. Onde está esse dinheiro?
          </legend>
          {choice(true, 'Na gaveta', '(não foi tirado, ou já voltou)')}
          {choice(false, 'Fora da gaveta', '(conta como dinheiro retirado)')}
          {takenOutBack === false && (
            <>
              <label>
                Quanto saiu da gaveta
                <input
                  {...selectOnFocus}
                  inputMode="decimal"
                  autoFocus
                  placeholder="0,00"
                  value={left}
                  disabled={sending}
                  onChange={(e) => {
                    setLeft(e.target.value);
                    setError(null);
                  }}
                />
              </label>
              {difference !== 0 && (
                <p className="field-warning">
                  Esse fechamento deu “{differenceText(difference)}”. Se a contagem estava errada,
                  digite quanto saiu de verdade.
                </p>
              )}
            </>
          )}
        </fieldset>
      )}
    </Dialog>
  );
}
