// Fechamento do caixa, em dois passos. Primeiro a pessoa conta: notas
// de cada valor, o total das moedas e, se quiser, o que a maquininha e o banco mostram de
// Pix, débito e crédito. Só depois a tela mostra quanto devia ter e se sobrou ou faltou; dá
// para recontar antes de fechar. O que foi digitado fica guardado até fechar, e o
// fechamento vale só para o caixa e a conta que a tela mostrou.
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
import { Link, useNavigate } from 'react-router';
import {
  CASH_NOTE_MAX_LENGTH,
  CASH_NOTE_VALUES,
  CASH_REOPEN_REASON,
  formatBRL,
  formatCentsNumber,
  parseBRL,
} from '@pdv/domain';
import { apiGet, apiSend, errorText, isRefusal, type ApiError } from '../api/client.ts';
import type { CashCurrent, CashReport, CashSummary, CheckedMethod } from '../api/types.ts';
import {
  clearCashDraft,
  emptyCashDraft,
  loadCashDraft,
  saveCashDraft,
  type CashDraft,
  type SavedCashDraft,
} from '../logic/cash-draft.ts';
import {
  buildCount,
  CHECKED_METHOD_LABELS,
  CHECKED_METHODS,
  checkedText,
  differenceColor,
  noteLabel,
  nothingCounted,
  parseCheckedAmount,
  parseNoteCount,
  parseOptionalAmount,
} from '../logic/cash-form.ts';
import { ErrorMessage, LoadError } from '../components/Message.tsx';
import { goToField, selectOnFocus } from '../components/select-on-focus.ts';
import { useMounted } from '../components/useMounted.ts';
import { amount, dayAndTime, shortDay, storeDay, timeOf } from '../logic/text.ts';
import { BigPrice, DifferenceBadge } from './cash/CashParts.tsx';

interface Counted {
  count: { notes: Record<string, number>; coinsCents: number };
  totalCents: number;
  checked: Record<CheckedMethod, number | null>;
}

/** Vendas menos os estornos feitos neste caixa. */
function systemTotals({ netByMethod }: CashSummary): Record<CheckedMethod, number> {
  return { pix: netByMethod.pix, debit: netByMethod.debit, credit: netByMethod.credit };
}

/**
 * O Enter leva de campo em campo e só no último confere. Antes, ia direto para a conta com a
 * contagem pela metade, mostrando quanto devia ter antes de contar.
 */
function nextField(event: KeyboardEvent<HTMLFormElement>): void {
  if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
  const inputs = [...event.currentTarget.querySelectorAll('input')];
  const next = inputs[inputs.indexOf(event.target) + 1];
  if (next === undefined && !event.repeat) return;
  event.preventDefault();
  if (!event.repeat) goToField(next);
}

function CountStep({
  draft,
  saved,
  totals,
  checking,
  checkError,
  onChange,
  onErase,
  onDone,
}: {
  draft: CashDraft;
  /** A contagem que estava guardada, enquanto ninguém a apaga. */
  saved: SavedCashDraft | null;
  totals: Record<CheckedMethod, number>;
  checking: boolean;
  checkError: string | null;
  onChange: (changed: Partial<CashDraft>) => void;
  onErase: () => void;
  onDone: (counted: Counted) => void;
}) {
  const { count: form, checked } = draft;
  const [error, setError] = useState<string | null>(null);
  const result = buildCount(form);
  const coins = parseOptionalAmount(form.coins);
  const submit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (checking) return;
    // O campo errado está marcado: o cursor já vai para ele.
    goToField(event.currentTarget.querySelector<HTMLInputElement>('[aria-invalid="true"]'));
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (nothingCounted(form)) {
      setError('Digite quantas notas há de cada valor. Gaveta vazia? Digite 0 nas moedas.');
      return;
    }
    const values: Partial<Record<CheckedMethod, number | null>> = {};
    for (const method of CHECKED_METHODS) {
      const value = parseCheckedAmount(checked[method]);
      if (value === undefined) {
        setError(`Confira o valor de ${CHECKED_METHOD_LABELS[method]}.`);
        return;
      }
      values[method] = value;
    }
    setError(null);
    onDone({
      count: result.count,
      totalCents: result.totalCents,
      checked: values as Record<CheckedMethod, number | null>,
    });
  };
  return (
    <form className="cols" onSubmit={submit} onKeyDown={nextField}>
      <section className="card">
        <h2>1. Conte o dinheiro da gaveta</h2>
        {saved !== null && (
          <div className={saved.outdated ? 'field-warning' : 'soft'}>
            Continuando a contagem de {savedWhen(saved.savedAt)}.
            {saved.outdated && ' Depois dela entrou ou saiu dinheiro: conte as notas de novo.'}{' '}
            <button type="button" className="link" onClick={onErase}>
              Começar do zero
            </button>
          </div>
        )}
        <table className="table compact cash-count">
          <thead>
            <tr>
              <th>Nota</th>
              <th>Quantas</th>
              <th className="money">Soma</th>
            </tr>
          </thead>
          <tbody>
            {CASH_NOTE_VALUES.map((value, index) => {
              const key = String(value);
              const count = parseNoteCount(form.notes[key] ?? '');
              return (
                <tr key={key}>
                  <td>{noteLabel(value)}</td>
                  <td>
                    <input
                      {...selectOnFocus}
                      inputMode="numeric"
                      aria-label={`Notas de ${noteLabel(value)}`}
                      aria-invalid={count === null ? true : undefined}
                      autoFocus={index === 0}
                      value={form.notes[key] ?? ''}
                      onChange={(e) => {
                        onChange({
                          count: { ...form, notes: { ...form.notes, [key]: e.target.value } },
                        });
                      }}
                    />
                  </td>
                  <td className="money">{count === null ? '—' : amount(count * value)}</td>
                </tr>
              );
            })}
            <tr>
              <td>
                Moedas<small>total em R$</small>
              </td>
              <td>
                <input
                  {...selectOnFocus}
                  inputMode="decimal"
                  aria-label="Total das moedas"
                  aria-invalid={coins === undefined ? true : undefined}
                  placeholder="0,00"
                  value={form.coins}
                  onChange={(e) => {
                    onChange({ count: { ...form, coins: e.target.value } });
                  }}
                />
              </td>
              <td className="money">{coins === undefined ? '—' : amount(coins ?? 0)}</td>
            </tr>
          </tbody>
        </table>
      </section>
      <div className="stack">
        <section className="tag">
          <p>Total contado</p>
          {result.ok ? (
            <BigPrice cents={result.totalCents} medium />
          ) : (
            <p className="price medium">—</p>
          )}
        </section>
        <section className="card form">
          <h2>Maquininha e banco</h2>
          <p className="soft">
            Opcional: digite os totais do dia, já sem o que foi devolvido, para o sistema conferir.
          </p>
          {CHECKED_METHODS.map((method) => (
            <Fragment key={method}>
              <label>
                {CHECKED_METHOD_LABELS[method]}
                <input
                  {...selectOnFocus}
                  inputMode="decimal"
                  placeholder="0,00"
                  aria-invalid={
                    parseCheckedAmount(checked[method]) === undefined ? true : undefined
                  }
                  value={checked[method]}
                  onChange={(e) => {
                    onChange({ checked: { ...checked, [method]: e.target.value } });
                  }}
                />
              </label>
              {totals[method] < 0 && (
                <p className="soft">
                  Foi devolvido mais do que vendido: digite com o sinal de menos, como −20,00.
                </p>
              )}
            </Fragment>
          ))}
        </section>
        <ErrorMessage text={error ?? checkError} />
        <button type="submit" className="primary big" disabled={checking}>
          {checking ? 'Conferindo…' : 'Conferir'}
        </button>
      </div>
    </form>
  );
}

/** O dinheiro tirado no fechamento desfeito: contou como retirado sem ter saído? */
function reopenWithdrawal(report: CashReport): number {
  return report.movements
    .filter((movement) => movement.reason === CASH_REOPEN_REASON && movement.reversedAt === null)
    .reduce((sum, movement) => sum + movement.amountCents, 0);
}

/** O que explica a diferença sem ser contagem errada: o dinheiro que se mexeu no meio. */
function DifferenceNote({
  report,
  movedCents,
  differenceCents,
}: {
  report: CashReport;
  movedCents: number;
  differenceCents: number;
}) {
  const takenOut = reopenWithdrawal(report);
  if (movedCents !== 0) {
    const value = formatBRL(Math.abs(movedCents));
    return (
      <p className="field-warning">
        {movedCents > 0
          ? `Depois que você começou a contar, entraram ${value} no caixa. Se esse dinheiro não ` +
            'está na contagem, conte de novo.'
          : `Depois que você começou a contar, saíram ${value} do caixa. Se esse dinheiro ainda ` +
            'está na contagem, conte de novo.'}
      </p>
    );
  }
  const cash = <Link to="/caixa">Caixa</Link>;
  if (takenOut > 0) {
    return (
      <p className="field-warning">
        Ao reabrir, {formatBRL(takenOut)} contaram como tirados da gaveta. Se não foi isso que saiu,
        desfaça essa retirada em {cash} e lance a certa.
      </p>
    );
  }
  // Reaberto dizendo que o dinheiro estava na gaveta.
  if (report.session.reopenCount > 0 && differenceCents < 0) {
    return (
      <p className="field-warning">
        Este caixa foi reaberto, e nada contou como tirado da gaveta. Se você tirou dinheiro ao
        fechar antes, lance em {cash} › Retirar dinheiro.
      </p>
    );
  }
  // O troco inicial digitado errado não é erro de contagem.
  const { openingFloatCents, suggestedFloatCents } = report.session;
  if (openingFloatCents !== suggestedFloatCents) {
    return (
      <p className="field-warning">
        O caixa abriu com {formatBRL(openingFloatCents)}
        {suggestedFloatCents !== null &&
          `, e no fechamento anterior ficaram ${formatBRL(suggestedFloatCents)}`}
        . Se o troco inicial foi digitado errado, corrija-o em {cash}.
      </p>
    );
  }
  return null;
}

function ReviewStep({
  report,
  movedCents,
  counted,
  draft,
  onChange,
  onRecount,
  onClosed,
  onRefused,
}: {
  report: CashReport;
  /** Quanto a conta mudou desde que a contagem começou. */
  movedCents: number;
  counted: Counted;
  draft: CashDraft;
  onChange: (changed: Partial<CashDraft>) => void;
  onRecount: () => void;
  onClosed: (report: CashReport) => void;
  /** O servidor recusou porque o caixa mudou: a tela passa a mostrar como ele está. */
  onRefused: (error: ApiError) => void;
}) {
  const { summary, session } = report;
  // Sem mexer no campo, fica o troco inicial; o que foi digitado vale na recontagem.
  const left =
    draft.left ?? formatCentsNumber(Math.min(session.openingFloatCents, counted.totalCents));
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const leftCents = parseBRL(left);
  const difference = counted.totalCents - summary.expectedCashCents;
  const totals = systemTotals(summary);
  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    if (sending) return;
    if (leftCents === null) {
      setError('Digite quanto fica na gaveta. Se não fica nada, digite 0.');
      return;
    }
    if (leftCents > counted.totalCents) {
      setError('Não dá para deixar mais do que o contado.');
      return;
    }
    setSending(true);
    apiSend<{ report: CashReport }>('POST', '/api/cash/close', {
      count: counted.count,
      leftInDrawerCents: leftCents,
      checked: counted.checked,
      note: draft.note.trim() === '' ? null : draft.note,
      seen: {
        sessionId: session.id,
        reopenCount: session.reopenCount,
        expectedCashCents: summary.expectedCashCents,
        totals,
      },
    })
      .then(({ report: closed }) => {
        onClosed(closed);
      })
      .catch((reason: unknown) => {
        setSending(false);
        setError(errorText(reason, 'Não consegui fechar o caixa.'));
        if (isRefusal(reason)) onRefused(reason);
      });
  };
  return (
    <form className="cols" onSubmit={submit} onKeyDown={nextField}>
      <div className="stack">
        <section className="card">
          <div className="card-header">
            <h2>2. Confira</h2>
            <DifferenceBadge cents={difference} />
          </div>
          <div className="kv">
            <span>Devia ter na gaveta</span>
            <strong>{formatBRL(summary.expectedCashCents)}</strong>
          </div>
          <div className="kv">
            <span>Você contou</span>
            <strong>{formatBRL(counted.totalCents)}</strong>
          </div>
          {difference !== 0 && (
            <p className="soft">Se errou a contagem, conte de novo antes de fechar.</p>
          )}
          {difference !== 0 && (
            <DifferenceNote report={report} movedCents={movedCents} differenceCents={difference} />
          )}
        </section>
        <section className="card">
          <h2>Pix e cartão</h2>
          <table className="table compact">
            <thead>
              <tr>
                <th />
                <th className="money">No sistema</th>
                <th className="money">Você digitou</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {CHECKED_METHODS.map((method) => {
                const value = counted.checked[method];
                return (
                  <tr key={method}>
                    <td>{CHECKED_METHOD_LABELS[method]}</td>
                    <td className="money">{amount(totals[method])}</td>
                    <td className="money">{value === null ? '—' : amount(value)}</td>
                    <td>
                      {value === null ? (
                        <span className="soft">{checkedText(totals[method], value)}</span>
                      ) : (
                        <span className={`badge ${differenceColor(value - totals[method])}`}>
                          {checkedText(totals[method], value)}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      </div>
      <section className="card form">
        <h2>3. Feche</h2>
        <label>
          Fica na gaveta para o troco de amanhã
          <input
            {...selectOnFocus}
            inputMode="decimal"
            value={left}
            onChange={(e) => {
              onChange({ left: e.target.value });
              setError(null);
            }}
          />
        </label>
        <div className="kv">
          <span>Tire da gaveta agora</span>
          <strong>
            {leftCents === null || leftCents > counted.totalCents
              ? '—'
              : formatBRL(counted.totalCents - leftCents)}
          </strong>
        </div>
        <label>
          Observação (opcional)
          <input
            value={draft.note}
            maxLength={CASH_NOTE_MAX_LENGTH}
            onChange={(e) => {
              onChange({ note: e.target.value });
            }}
          />
        </label>
        <ErrorMessage text={error} />
        <div className="actions">
          <button type="submit" className="primary big" disabled={sending}>
            {sending ? 'Fechando…' : 'Fechar o caixa'}
          </button>
          <button type="button" disabled={sending} onClick={onRecount}>
            Contar de novo
          </button>
        </div>
      </section>
    </form>
  );
}

/** "23:40", ou com o dia, se não foi hoje. */
function savedWhen(savedAt: string): string {
  const today = storeDay(new Date().toISOString());
  return storeDay(savedAt) === today ? timeOf(savedAt) : dayAndTime(savedAt);
}

function Closing({ opened, saved }: { opened: CashReport; saved: SavedCashDraft | null }) {
  const navigate = useNavigate();
  const mounted = useMounted();
  const [report, setReport] = useState(opened);
  const [initial] = useState(() => saved?.draft ?? emptyCashDraft());
  const [draft, setDraft] = useState(initial);
  const [resumed, setResumed] = useState(saved);
  const [counted, setCounted] = useState<Counted | null>(null);
  const [checking, setChecking] = useState(false);
  // Falha ao conferir: o formulário fica, com a contagem digitada, para tentar de novo.
  const [checkError, setCheckError] = useState<string | null>(null);
  // Quanto devia haver na gaveta quando esta contagem começou: a venda que entra no meio dela
  // virava falta, sem nada que explicasse.
  const [startCents, setStartCents] = useState(
    saved?.startCents ?? opened.summary.expectedCashCents,
  );
  /** A conferência e o começo que valem: os de antes perdem a vez. */
  const checks = useRef(0);
  const starts = useRef(0);
  const { session } = report;

  useEffect(() => {
    if (draft !== initial) {
      saveCashDraft(window.localStorage, session, startCents, draft, new Date());
    }
  }, [draft, initial, session, startCents]);

  /** A primeira nota contada: a conta que vale é a deste momento, não a de quando abriu. */
  const start = (): void => {
    starts.current += 1;
    const mine = starts.current;
    apiGet<CashCurrent>('/api/cash/current')
      .then(({ open }) => {
        if (mine === starts.current && open?.session.id === session.id) {
          setStartCents(open.summary.expectedCashCents);
        }
      })
      .catch(() => undefined);
  };
  const change = (changed: Partial<CashDraft>): void => {
    if (changed.count !== undefined && nothingCounted(draft.count)) start();
    // Corrigiu durante o "Conferindo…": ele valia para a contagem de antes.
    if (checking) {
      checks.current += 1;
      setChecking(false);
    }
    setDraft((current) => ({ ...current, ...changed }));
  };
  /** No lugar da contagem: "Voltar" não cai numa tela de caixa já fechado. */
  const showClosing = (id: number, notice?: string): void => {
    clearCashDraft(window.localStorage);
    if (!mounted.current) return;
    void navigate(`/caixa/${String(id)}`, {
      replace: true,
      state: notice === undefined ? null : { notice },
    });
  };
  const closedElsewhere = (): void => {
    showClosing(
      session.id,
      'Este caixa já tinha sido fechado, em outra tela. A contagem que você digitou agora não foi usada.',
    );
  };

  const check = (next: Counted): void => {
    // As contas mais recentes (outra retirada pode ter entrado enquanto contava).
    setCheckError(null);
    setChecking(true);
    checks.current += 1;
    const mine = checks.current;
    apiGet<CashCurrent>('/api/cash/current')
      .then(({ open }) => {
        if (mine !== checks.current) return;
        if (open?.session.id !== session.id) {
          closedElsewhere();
          return;
        }
        setReport(open);
        setCounted(next);
      })
      .catch((reason: unknown) => {
        if (mine !== checks.current) return;
        // Antes, a tela inteira virava a mensagem de erro, e a contagem se perdia.
        const text = errorText(reason, 'Não consegui conferir com o servidor. Tente de novo.');
        setCheckError(`${text} A contagem continua aqui.`);
      })
      .finally(() => {
        if (mine === checks.current) setChecking(false);
      });
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Fechar o caixa</h1>
          <p className="soft">{shortDay(session.businessDate)}</p>
        </div>
        <Link to="/caixa">Voltar</Link>
      </div>
      {counted === null ? (
        <CountStep
          draft={draft}
          saved={resumed}
          totals={systemTotals(report.summary)}
          checking={checking}
          checkError={checkError}
          onChange={change}
          onErase={() => {
            clearCashDraft(window.localStorage);
            change(emptyCashDraft());
            setStartCents(report.summary.expectedCashCents);
            setResumed(null);
          }}
          onDone={check}
        />
      ) : (
        <ReviewStep
          report={report}
          movedCents={report.summary.expectedCashCents - startCents}
          counted={counted}
          draft={draft}
          onChange={change}
          onRecount={() => {
            setCounted(null);
            // Outra contagem: ela já parte do dinheiro que entrou até aqui.
            starts.current += 1;
            setStartCents(report.summary.expectedCashCents);
            setResumed((now) => (now === null ? null : { ...now, outdated: false }));
          }}
          onClosed={(closed) => {
            showClosing(closed.session.id);
          }}
          onRefused={(refusal) => {
            const now = refusal.details?.report as CashReport | undefined;
            if (refusal.code === 'CASH_SESSION_CLOSED') closedElsewhere();
            else if (now !== undefined) setReport(now);
          }}
        />
      )}
    </div>
  );
}

function Nothing({ children }: { children: ReactNode }) {
  return (
    <div className="page">
      {children}
      <Link to="/caixa">Voltar ao caixa</Link>
    </div>
  );
}

export function CashCloseScreen() {
  const [start, setStart] = useState<{ open: CashReport | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    apiGet<CashCurrent>('/api/cash/current')
      .then(({ open }) => {
        setStart({ open });
      })
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui carregar o caixa.'));
      });
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (start === null) {
    if (error === null) return <p className="soft centered">Carregando…</p>;
    return (
      <Nothing>
        <LoadError
          text={error}
          onRetry={() => {
            setError(null);
            load();
          }}
        />
      </Nothing>
    );
  }
  if (start.open === null) {
    return (
      <Nothing>
        <p>O caixa já está fechado.</p>
      </Nothing>
    );
  }
  return <Closing opened={start.open} saved={loadCashDraft(window.localStorage, start.open)} />;
}
