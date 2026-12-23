// Caixa de hoje: quanto foi vendido, as vendas, o dinheiro
// retirado e colocado, e o caminho para fechar. Para a contagem não ser influenciada, o total
// que devia estar na gaveta só aparece no fechamento, depois de contar.
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Link, useLocation } from 'react-router';
import {
  CASH_REASON_MAX_LENGTH,
  formatBRL,
  formatCentsNumber,
  parseBRL,
  type CashMovementType,
} from '@pdv/domain';
import { apiGet, apiSend, errorText, isRefusal, type ApiError } from '../api/client.ts';
import type { CashCurrent, CashMovement, CashReport, CashSession } from '../api/types.ts';
import { useCashStatus, useStoreToday } from '../components/cash-status.ts';
import { Dialog } from '../components/Dialog.tsx';
import { enterStops } from '../components/enter-stops.ts';
import { ErrorMessage, LoadError, OkMessage } from '../components/Message.tsx';
import { goToNamedField, selectOnFocus } from '../components/select-on-focus.ts';
import { CashTabs } from '../components/Tabs.tsx';
import { useNotice } from '../components/useNotice.ts';
import { useRefresh } from '../components/useRefresh.ts';
import { lostMovementText, movementDoneText, type SentMovement } from '../logic/cash-form.ts';
import { newClientId } from '../logic/pending-sale.ts';
import { amount, dayAndTime, shortDay, timeOf } from '../logic/text.ts';
import { useSingleUser } from '../session/SessionContext.tsx';
import {
  MovementsList,
  OtherDayReturns,
  ReopenDialog,
  SessionSales,
  SoldCard,
} from './cash/CashParts.tsx';

const MOVEMENT_TEXT: Readonly<
  Record<CashMovementType, { title: string; reason: string; failed: string }>
> = {
  withdrawal: {
    title: 'Retirar dinheiro',
    reason: 'Ex.: pagar fornecedor, depositar',
    failed: 'Não consegui registrar a retirada.',
  },
  supply: {
    title: 'Colocar dinheiro',
    reason: 'Ex.: mais troco',
    failed: 'Não consegui registrar o dinheiro colocado.',
  },
};

interface DialogEvents {
  onDone: (text: string) => void;
  /** O caixa já não está como a tela mostra: ela busca de novo, atrás da janela. */
  onRefused: (refusal: ApiError) => void;
}

function MovementDialog({
  type,
  onDone,
  onRefused,
  onCancel,
}: {
  type: CashMovementType;
  /** `lost`: o pedido foi, e a resposta não veio: ninguém sabe se ele entrou. */
  onCancel: (lost: SentMovement | null) => void;
} & DialogEvents) {
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Um clique só: o botão fica parado enquanto o pedido vai, e o identificador é o
  // mesmo enquanto a janela estiver aberta, para o reenvio não lançar de novo.
  const [sending, setSending] = useState(false);
  const [lost, setLost] = useState<SentMovement | null>(null);
  const [clientId] = useState(() => newClientId());
  const text = MOVEMENT_TEXT[type];
  const submit = (): void => {
    if (sending) return;
    const amountCents = parseBRL(value);
    if (amountCents === null || amountCents === 0) {
      setError('Digite o valor. Ex.: 50,00.');
      goToNamedField('value');
      return;
    }
    if (reason.trim() === '') {
      setError('Digite o motivo.');
      goToNamedField('reason');
      return;
    }
    setSending(true);
    const sent = { type, amountCents, reason: reason.trim() };
    apiSend<{ movement: CashMovement }>('POST', '/api/cash/movements', { clientId, ...sent })
      .then(({ movement }) => {
        onDone(movementDoneText(type, movement.amountCents));
      })
      .catch((reason_: unknown) => {
        setSending(false);
        setError(errorText(reason_, text.failed));
        if (isRefusal(reason_)) onRefused(reason_);
        else setLost(sent);
      });
  };
  return (
    <Dialog
      title={text.title}
      busy={sending}
      error={error}
      actions={
        <button type="submit" className="primary" disabled={sending}>
          {sending ? 'Registrando…' : text.title}
        </button>
      }
      onClose={() => {
        onCancel(lost);
      }}
      onSubmit={submit}
    >
      <label>
        Valor
        <input
          {...enterStops}
          data-field="value"
          inputMode="decimal"
          autoFocus
          placeholder="0,00"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
        />
      </label>
      <label>
        Motivo
        <input
          {...enterStops}
          data-field="reason"
          value={reason}
          placeholder={text.reason}
          maxLength={CASH_REASON_MAX_LENGTH}
          onChange={(e) => {
            setReason(e.target.value);
            setError(null);
          }}
        />
      </label>
    </Dialog>
  );
}

function UndoDialog({
  movement,
  onDone,
  onRefused,
  onCancel,
}: { movement: CashMovement; onCancel: (unanswered: boolean) => void } & DialogEvents) {
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  const confirm = (): void => {
    if (sending) return;
    setSending(true);
    apiSend('POST', `/api/cash/movements/${String(movement.id)}/undo`)
      .then(() => {
        onDone('Desfeito.');
      })
      .catch((reason: unknown) => {
        setSending(false);
        setError(errorText(reason, 'Não consegui desfazer.'));
        if (isRefusal(reason)) onRefused(reason);
        else setUnanswered(true);
      });
  };
  return (
    <Dialog
      title="Desfazer?"
      busy={sending}
      error={error}
      actions={
        <button type="button" className="danger" disabled={sending} onClick={confirm}>
          {sending ? 'Desfazendo…' : 'Desfazer'}
        </button>
      }
      onClose={() => {
        onCancel(unanswered);
      }}
    >
      <p>
        {movementDoneText(movement.type, movement.amountCents)} Motivo: {movement.reason}.
      </p>
    </Dialog>
  );
}

function OpenForm({
  opening,
  onOpened,
  onRefused,
}: {
  opening: NonNullable<CashCurrent['opening']>;
  onOpened: () => void;
  /** Já há um caixa aberto: a tela passa a mostrá-lo. */
  onRefused: (text: string) => void;
}) {
  const suggested = opening.suggestedFloatCents;
  // `null` enquanto a pessoa não mexe: vale o sugerido, que muda se outro aparelho fechar.
  const [edited, setValue] = useState<string | null>(null);
  const value = edited ?? (suggested === null ? '' : formatCentsNumber(suggested));
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const typed = parseBRL(value);
  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    if (sending) return;
    if (typed === null) {
      setError('Digite o dinheiro que está na gaveta. Sem troco, digite 0.');
      return;
    }
    setSending(true);
    apiSend<{ report: CashReport }>('POST', '/api/cash/open', { openingFloatCents: typed })
      .then(onOpened)
      .catch((reason: unknown) => {
        setSending(false);
        setError(errorText(reason, 'Não consegui abrir o caixa.'));
        if (isRefusal(reason)) onRefused(reason.message);
      });
  };
  if (opening.blocked !== null) return <p className="field-warning">{opening.blocked}</p>;
  return (
    <form className="tag form open-cash" onSubmit={submit}>
      <h2>Abrir o caixa de {shortDay(opening.businessDate).toLowerCase()}</h2>
      <label>
        Dinheiro na gaveta para o troco
        <input
          {...selectOnFocus}
          inputMode="decimal"
          autoFocus
          placeholder="0,00"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
        />
      </label>
      {suggested !== null &&
        (typed !== null && typed !== suggested ? (
          <p className="field-warning">
            No último fechamento ficaram {formatBRL(suggested)}. Confira a gaveta.
          </p>
        ) : (
          <p className="soft">É o que ficou na gaveta no último fechamento.</p>
        ))}
      <ErrorMessage text={error} />
      <div className="actions">
        {/* O valor lido, no botão: "12000" são R$ 12.000,00, e não R$ 120,00. */}
        <button type="submit" className="primary big" disabled={sending}>
          Abrir o caixa{typed !== null && ` com ${formatBRL(typed)}`}
        </button>
      </div>
    </form>
  );
}

/** Corrige o troco inicial digitado errado, com o caixa aberto. */
function OpeningDialog({
  session,
  onDone,
  onRefused,
  onCancel,
}: { session: CashSession; onCancel: (unanswered: boolean) => void } & DialogEvents) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  const typed = parseBRL(value);
  const submit = (): void => {
    if (sending) return;
    if (typed === null) {
      setError('Digite o dinheiro que havia na gaveta ao abrir. Sem troco, digite 0.');
      goToNamedField('opening');
      return;
    }
    setSending(true);
    apiSend('POST', `/api/cash/sessions/${String(session.id)}/opening`, {
      openingFloatCents: typed,
      fromCents: session.openingFloatCents,
    })
      .then(() => {
        onDone(`Troco inicial corrigido para ${formatBRL(typed)}.`);
      })
      .catch((reason: unknown) => {
        setSending(false);
        setError(errorText(reason, 'Não consegui corrigir o troco inicial.'));
        if (isRefusal(reason)) onRefused(reason);
        else setUnanswered(true);
      });
  };
  return (
    <Dialog
      title="Corrigir o troco inicial"
      busy={sending}
      error={error}
      actions={
        <button type="submit" className="primary" disabled={sending}>
          {sending ? 'Corrigindo…' : 'Corrigir'}
        </button>
      }
      onClose={() => {
        onCancel(unanswered);
      }}
      onSubmit={submit}
    >
      <p>
        O caixa abriu com {formatBRL(session.openingFloatCents)}. Tirou ou colocou dinheiro depois?
        Use Retirar ou Colocar dinheiro.
      </p>
      <label>
        Dinheiro que havia na gaveta ao abrir
        <input
          {...enterStops}
          data-field="opening"
          inputMode="decimal"
          autoFocus
          placeholder="0,00"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
        />
        {typed !== null && <span className="field-hint">{formatBRL(typed)}</span>}
      </label>
    </Dialog>
  );
}

type OpenDialog =
  | { kind: 'movement'; type: CashMovementType }
  | { kind: 'opening'; session: CashSession }
  | { kind: 'undo'; movement: CashMovement }
  | { kind: 'reopen'; session: CashSession }
  | null;

function OpenCash({
  report,
  onDialog,
}: {
  report: CashReport;
  onDialog: (dialog: OpenDialog) => void;
}) {
  const { session, summary } = report;
  const today = useStoreToday();
  const suggested = session.suggestedFloatCents;
  return (
    <div className="cols narrow-first">
      <div className="stack">
        <SoldCard
          label={
            today === null || session.businessDate === today
              ? 'Vendido hoje'
              : `Vendido em ${shortDay(session.businessDate).toLowerCase()}`
          }
          summary={summary}
        />
        <section className="card" aria-labelledby="drawer-title">
          <h2 id="drawer-title">Dinheiro na gaveta</h2>
          <div className="kv">
            <span>
              Troco inicial
              {suggested !== null && suggested !== session.openingFloatCents && (
                <small>No fechamento anterior ficaram {formatBRL(suggested)}</small>
              )}{' '}
              <button
                type="button"
                className="link"
                aria-label="Corrigir o troco inicial"
                onClick={() => {
                  onDialog({ kind: 'opening', session });
                }}
              >
                Corrigir
              </button>
            </span>
            <strong>{amount(session.openingFloatCents)}</strong>
          </div>
          <MovementsList
            report={report}
            onUndo={(movement) => {
              onDialog({ kind: 'undo', movement });
            }}
          />
        </section>
      </div>
      <div className="stack">
        <SessionSales report={report} />
        <OtherDayReturns report={report} />
      </div>
    </div>
  );
}

function ClosedCash({
  current,
  onDialog,
  onOpened,
  onRefused,
}: {
  current: CashCurrent;
  onDialog: (dialog: OpenDialog) => void;
  onOpened: () => void;
  onRefused: (text: string) => void;
}) {
  const { reopenable, opening } = current;
  const [openNext, setOpenNext] = useState(false);
  // O caixa da data já foi fechado e pode ser reaberto: o aviso de reabrir basta.
  const canOpen = opening !== null && (opening.blocked === null || reopenable === null);
  // Entre a meia-noite e o prazo, vender mais é na noite que ainda não acabou: abrir o caixa
  // do dia seguinte fica em segundo lugar, atrás de um botão.
  const showForm = canOpen && (reopenable === null || openNext);
  return (
    <>
      {reopenable !== null && (
        <section className="card">
          <h2>O caixa de {shortDay(reopenable.businessDate).toLowerCase()} já foi fechado</h2>
          <p className="soft">
            Vai vender mais ou esqueceu uma venda? Reabra-o até {dayAndTime(reopenable.reopenUntil)}
            .
          </p>
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                onDialog({ kind: 'reopen', session: reopenable });
              }}
            >
              Reabrir o caixa
            </button>
            <Link className="button" to={`/caixa/${String(reopenable.id)}`}>
              Ver o fechamento
            </Link>
          </div>
        </section>
      )}
      {showForm && <OpenForm opening={opening} onOpened={onOpened} onRefused={onRefused} />}
      {canOpen && !showForm && (
        <div className="actions">
          <button
            type="button"
            className="link"
            onClick={() => {
              setOpenNext(true);
            }}
          >
            Abrir o caixa de {shortDay(opening.businessDate).toLowerCase()}
          </button>
        </div>
      )}
    </>
  );
}

/** De quanto em quanto tempo pergunta se o lançamento sem resposta entrou. */
const LOST_RETRY_MS = 3000;

/** Lançamento sem resposta, o caixa dele e os que a lista já tinha antes. */
interface LostMovement {
  sessionId: number | null;
  sent: SentMovement;
  known: readonly number[];
}

export function CashScreen() {
  const singleUser = useSingleUser();
  const { key } = useLocation();
  const { refresh: refreshStatus } = useCashStatus();
  const [current, setCurrent] = useState<CashCurrent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const notice = useNotice();
  const [warning, setWarning] = useState(notice);
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [lost, setLost] = useState<LostMovement | null>(null);

  // Só a resposta do último pedido vale: a de uma atualização lenta não desfaz a de agora.
  const request = useRef(0);
  const load = useCallback((background = false) => {
    request.current += 1;
    const mine = request.current;
    apiGet<CashCurrent>('/api/cash/current', { background })
      .then((next) => {
        if (mine !== request.current) return;
        setCurrent(next);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (background || mine !== request.current) return;
        setError(errorText(reason, 'Não consegui carregar o caixa.'));
      });
  }, []);

  // Clicar de novo em Caixa também busca.
  useEffect(() => {
    load();
  }, [load, key]);
  // A venda feita em outro computador aparece sozinha.
  useRefresh(() => {
    load(true);
  });

  const done = (text: string): void => {
    setDialog(null);
    setMessage(text);
    setWarning(null);
    load();
    refreshStatus();
  };
  const events: DialogEvents = {
    onDone: done,
    onRefused: () => {
      load(true);
    },
  };
  /** Sem resposta, a janela que fecha não sabe o que valeu: a tela busca de novo. */
  const cancel = (unanswered: boolean): void => {
    setDialog(null);
    if (!unanswered) return;
    load();
    refreshStatus();
  };

  // A retirada que ficou sem resposta podia ter entrado, e a lista de antes não dizia: refeita,
  // entrava duas vezes. Até o servidor responder, não dá para lançar outra.
  useEffect(() => {
    if (lost === null) return undefined;
    let timer: number | undefined;
    let stopped = false;
    const ask = (): void => {
      apiGet<CashCurrent>('/api/cash/current', { background: true })
        .then((next) => {
          if (stopped) return;
          request.current += 1;
          setCurrent(next);
          setError(null);
          setLost(null);
          const same = next.open?.session.id === lost.sessionId ? next.open : null;
          const { text, entered } = lostMovementText(same?.movements ?? null, lost);
          setMessage(entered ? text : null);
          setWarning(entered ? null : text);
        })
        .catch(() => {
          if (!stopped) timer = window.setTimeout(ask, LOST_RETRY_MS);
        });
    };
    ask();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [lost]);
  const open = current?.open ?? null;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{current === null ? 'Caixa' : open === null ? 'Caixa fechado' : 'Caixa aberto'}</h1>
          {open !== null && (
            <p className="soft">
              {shortDay(open.session.businessDate)}, desde {timeOf(open.session.openedAt)}
              {!singleUser && ` · ${open.session.openedBy}`}
              {open.session.reopenCount > 0 && ' · reaberto'}
            </p>
          )}
        </div>
        {open !== null && (
          <div className="actions">
            <button
              type="button"
              disabled={lost !== null}
              onClick={() => {
                setDialog({ kind: 'movement', type: 'withdrawal' });
              }}
            >
              Retirar dinheiro
            </button>
            <button
              type="button"
              disabled={lost !== null}
              onClick={() => {
                setDialog({ kind: 'movement', type: 'supply' });
              }}
            >
              Colocar dinheiro
            </button>
            <Link className="button primary" to="/caixa/fechar">
              Fechar o caixa
            </Link>
          </div>
        )}
      </div>
      <CashTabs />
      <LoadError
        text={error}
        onRetry={() => {
          setError(null);
          load();
        }}
      />
      <OkMessage text={message} />
      {warning !== null && (
        <p className="field-warning" role="alert">
          {warning}
        </p>
      )}
      {current === null
        ? error === null && <p className="soft">Carregando…</p>
        : (open !== null && <OpenCash report={open} onDialog={setDialog} />) || (
            <ClosedCash
              current={current}
              onDialog={setDialog}
              onOpened={() => {
                done('Caixa aberto. Boas vendas!');
              }}
              onRefused={done}
            />
          )}

      {dialog?.kind === 'movement' && (
        <MovementDialog
          type={dialog.type}
          {...events}
          onCancel={(sent) => {
            setDialog(null);
            if (sent === null) return;
            setMessage(null);
            setWarning(
              'Não deu para confirmar o lançamento. Esperando o servidor dizer se ele entrou…',
            );
            setLost({
              sessionId: open?.session.id ?? null,
              sent,
              known: (open?.movements ?? []).map(({ id }) => id),
            });
          }}
        />
      )}
      {dialog?.kind === 'opening' && (
        <OpeningDialog session={dialog.session} {...events} onCancel={cancel} />
      )}
      {dialog?.kind === 'undo' && (
        <UndoDialog movement={dialog.movement} {...events} onCancel={cancel} />
      )}
      {dialog?.kind === 'reopen' && (
        <ReopenDialog
          session={dialog.session}
          {...events}
          onDone={() => {
            done('Caixa reaberto.');
          }}
          onCancel={cancel}
        />
      )}
    </div>
  );
}
