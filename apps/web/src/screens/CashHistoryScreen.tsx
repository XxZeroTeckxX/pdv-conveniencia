// Dias anteriores: os caixas do período, com o vendido e se o
// dinheiro, o Pix e o cartão conferiram; a planilha do período; e o fechamento de cada dia.
import { useCallback, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { CASH_NOTE_VALUES, formatBRL, reportFileName, type ReportPeriod } from '@pdv/domain';
import { apiGet } from '../api/client.ts';
import type { CashClosing, CashReport, CashSummary, ClosingsReport } from '../api/types.ts';
import { BackLink } from '../components/BackLink.tsx';
import { useStoreToday } from '../components/cash-status.ts';
import { LoadError } from '../components/Message.tsx';
import { PeriodPicker } from '../components/PeriodPicker.tsx';
import { useScrollRestore } from '../components/scroll-memory.ts';
import { CashTabs } from '../components/Tabs.tsx';
import { useLive } from '../components/useLive.ts';
import { useNotice } from '../components/useNotice.ts';
import {
  CHECKED_METHOD_LABELS,
  CHECKED_METHODS,
  checkedMethodsSummary,
  checkedText,
  differenceColor,
  noteLabel,
} from '../logic/cash-form.ts';
import { closingsCsv, periodParams, readPeriod } from '../logic/reports.ts';
import { amount, dayAndTime, shortDay } from '../logic/text.ts';
import { useSingleUser } from '../session/SessionContext.tsx';
import {
  DifferenceBadge,
  MovementsList,
  OtherDayReturns,
  ReopenDialog,
  SessionSales,
  SoldCard,
} from './cash/CashParts.tsx';
import { DownloadButton, LoadState, useReport } from './reports/common.tsx';

function DaysTable({ report }: { report: ClosingsReport }) {
  const { rows, totals } = report;
  if (rows.length === 0) return <p className="soft">Nenhum caixa neste período.</p>;
  return (
    // Na resolução mínima, a tabela larga rola dentro do cartão, não a página.
    <section className="card flush table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th>Dia</th>
            <th className="money">Vendas</th>
            <th className="money">Vendido</th>
            <th>Dinheiro na gaveta</th>
            <th>Pix e cartão</th>
          </tr>
        </thead>
        <tbody>
          {rows.toReversed().map((row) => (
            <tr key={row.sessionId} className="opens">
              <td className="nowrap">
                <Link
                  className="row-link"
                  to={row.status === 'open' ? '/caixa' : `/caixa/${String(row.sessionId)}`}
                >
                  {shortDay(row.businessDate)}
                </Link>
              </td>
              <td className="money">{row.salesCount}</td>
              <td className="money">{amount(row.salesTotalCents - row.refundsTotalCents)}</td>
              <td>
                {row.differenceCents === null ? (
                  <span className="soft">Caixa aberto</span>
                ) : (
                  <DifferenceBadge cents={row.differenceCents} />
                )}
              </td>
              <td>
                {row.status === 'closed' && (
                  <span className="chips">
                    {checkedMethodsSummary(row.methods).map((item) =>
                      item.color === null ? (
                        <span key={item.text} className="soft">
                          {item.text}
                        </span>
                      ) : (
                        <span key={item.text} className={`badge ${item.color}`}>
                          {item.text}
                        </span>
                      ),
                    )}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th>Total</th>
            <th className="money">{rows.reduce((sum, row) => sum + row.salesCount, 0)}</th>
            <th className="money">{amount(totals.salesTotalCents - totals.refundsTotalCents)}</th>
            <th colSpan={2}>
              {totals.shortCents < 0 && (
                <span className="badge red">Faltou {formatBRL(-totals.shortCents)}</span>
              )}{' '}
              {totals.overCents > 0 && (
                <span className="badge orange">Sobrou {formatBRL(totals.overCents)}</span>
              )}
            </th>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

function DaysOf({ period }: { period: ReportPeriod }) {
  const loaded = useReport<ClosingsReport>(
    `/api/reports/closings?from=${period.from}&to=${period.to}`,
  );
  const report = loaded.data;
  // Voltar do detalhe de um dia deixava a lista no começo.
  useScrollRestore(report !== null);
  if (report === null) return <LoadState loaded={loaded} />;
  return (
    <>
      <DaysTable report={report} />
      {report.rows.length > 0 && (
        <div className="actions">
          <DownloadButton
            fileName={reportFileName('caixa', report.period)}
            build={() => closingsCsv(report)}
          />
        </div>
      )}
    </>
  );
}

export function CashDaysScreen() {
  const [params, setParams] = useSearchParams();
  const today = useStoreToday();
  const state = today === null ? null : readPeriod(params, today);
  return (
    <div className="page">
      <h1>Caixa</h1>
      <CashTabs />
      {today !== null && state !== null && (
        <>
          <PeriodPicker
            state={state}
            today={today}
            onChange={(next) => {
              const search = new URLSearchParams(periodParams(next));
              const now = new URLSearchParams(periodParams(state));
              setParams(search, { replace: search.toString() === now.toString() });
            }}
          />
          <DaysOf period={state.period} />
        </>
      )}
    </div>
  );
}

/** A conta da gaveta: do troco inicial ao que foi contado. */
function DrawerCard({ summary, closing }: { summary: CashSummary; closing: CashClosing }) {
  const rows: readonly [string, number][] = [
    ['Troco inicial', summary.openingFloatCents],
    ['Vendas em dinheiro', summary.cashReceivedCents - summary.changeCents],
    ['Devolvido em dinheiro', -summary.cashRefundsCents],
    ['Colocado', summary.suppliesCents],
    ['Retirado', -summary.withdrawalsCents],
  ];
  const notes = CASH_NOTE_VALUES.filter((value) => (closing.count.notes[String(value)] ?? 0) > 0);
  return (
    <section className="card" aria-labelledby="drawer-title">
      <div className="card-header">
        <h2 id="drawer-title">Dinheiro na gaveta</h2>
        <DifferenceBadge cents={closing.differenceCents} />
      </div>
      {rows
        .filter(([label, cents]) => cents !== 0 || label === 'Troco inicial')
        .map(([label, cents]) => (
          <div className="kv" key={label}>
            <span>{label}</span>
            <strong>{amount(cents)}</strong>
          </div>
        ))}
      <div className="kv strong">
        <span>Devia ter</span>
        <strong>{amount(closing.expectedCashCents)}</strong>
      </div>
      <div className="kv strong">
        <span>Foi contado</span>
        <strong>{amount(closing.countedCashCents)}</strong>
      </div>
      <div className="kv">
        <span>Ficou para o troco do dia seguinte</span>
        <strong>{amount(closing.leftInDrawerCents)}</strong>
      </div>
      <div className="kv">
        <span>Tirado ao fechar</span>
        <strong>{amount(closing.takenOutCents)}</strong>
      </div>
      <details>
        <summary>Ver as notas contadas</summary>
        {notes.map((value) => {
          const quantity = closing.count.notes[String(value)] ?? 0;
          return (
            <div className="kv" key={value}>
              <span>
                {quantity} de {noteLabel(value)}
              </span>
              <strong>{amount(quantity * value)}</strong>
            </div>
          );
        })}
        <div className="kv">
          <span>Moedas</span>
          <strong>{amount(closing.count.coinsCents)}</strong>
        </div>
      </details>
    </section>
  );
}

function MethodsCard({ closing }: { closing: CashClosing }) {
  return (
    <section className="card" aria-labelledby="methods-title">
      <h2 id="methods-title">Pix e cartão</h2>
      <table className="table compact">
        <thead>
          <tr>
            <th />
            <th className="money">No sistema</th>
            <th className="money">Na maquininha ou banco</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {CHECKED_METHODS.map((method) => {
            const system = closing.totals[method];
            const checked = closing.checked[method];
            return (
              <tr key={method}>
                <td>{CHECKED_METHOD_LABELS[method]}</td>
                <td className="money">{amount(system)}</td>
                <td className="money">{checked === null ? '—' : amount(checked)}</td>
                <td>
                  {checked === null ? (
                    <span className="soft">{checkedText(system, checked)}</span>
                  ) : (
                    <span className={`badge ${differenceColor(checked - system)}`}>
                      {checkedText(system, checked)}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export function CashReportScreen() {
  const { id } = useParams();
  const navigate = useNavigate();
  const singleUser = useSingleUser();
  const notice = useNotice();
  const [reopening, setReopening] = useState(false);

  // Reaberto e fechado de novo noutro computador, a tela seguia com o fechamento de antes, até
  // recarregar.
  const load = useCallback(
    async (background: boolean) => {
      const url = `/api/cash/sessions/${id ?? ''}`;
      return (await apiGet<{ report: CashReport }>(url, { background })).report;
    },
    [id],
  );
  const { data: report, error, reload } = useLive(load, 'Não consegui carregar o caixa.');
  /** O caixa aberto tem a tela dele, que mostra também o que o servidor disse. */
  const goToOpen = (message?: string): void => {
    void navigate('/caixa', {
      replace: true,
      state: message === undefined ? null : { notice: message },
    });
  };

  if (report === null) {
    if (error === null) return <p className="soft centered">Carregando…</p>;
    return (
      <div className="page">
        <LoadError text={error} onRetry={reload} />
        <Link to="/caixa/anteriores">Dias anteriores</Link>
      </div>
    );
  }

  const { session, summary } = report;
  const closing = session.closing;
  if (closing === null) return <Navigate to="/caixa" replace />;
  const suggested = session.suggestedFloatCents;
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <BackLink to="/caixa/anteriores" />
          <h1>Caixa de {shortDay(session.businessDate).toLowerCase()}</h1>
          <p className="soft">
            Aberto {dayAndTime(session.openedAt)}
            {!singleUser && ` por ${session.openedBy}`} · Fechado {dayAndTime(closing.closedAt)}
            {!singleUser && ` por ${closing.closedBy}`}
            {session.reopenCount > 0 && ' · Foi reaberto'}
          </p>
        </div>
        {report.canReopen && (
          <button
            type="button"
            onClick={() => {
              setReopening(true);
            }}
          >
            Reabrir o caixa
          </button>
        )}
      </div>
      {notice !== null && (
        <p className="field-warning" role="alert">
          {notice}
        </p>
      )}
      {suggested !== null && suggested !== session.openingFloatCents && (
        <p className="field-warning">
          O caixa abriu com {formatBRL(session.openingFloatCents)}, mas no fechamento anterior
          ficaram {formatBRL(suggested)} na gaveta.
        </p>
      )}
      <div className="cols narrow-first">
        <SoldCard label="Vendido no dia" summary={summary} />
        <DrawerCard summary={summary} closing={closing} />
      </div>
      <MethodsCard closing={closing} />
      {closing.note !== null && (
        <section className="card">
          <h2>Observação</h2>
          <p>{closing.note}</p>
        </section>
      )}
      {report.movements.length > 0 && (
        <section className="card">
          <h2>Dinheiro retirado e colocado</h2>
          <MovementsList report={report} />
        </section>
      )}
      <OtherDayReturns report={report} />
      <SessionSales report={report} />

      {reopening && (
        <ReopenDialog
          session={session}
          onDone={goToOpen}
          onRefused={(refusal) => {
            if (refusal.code === 'CASH_REOPENED_OTHERWISE') goToOpen(refusal.message);
            else reload();
          }}
          onCancel={(unanswered) => {
            setReopening(false);
            if (unanswered) reload();
          }}
        />
      )}
    </div>
  );
}
