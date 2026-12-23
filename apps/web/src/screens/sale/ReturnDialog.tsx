// Janela de cancelamento e devolução: motivo da lista e observação,
// "volta ao estoque?" (padrão sim), na devolução as unidades de cada linha (de um fardo de
// 12, dá para devolver 6), e o valor em cada forma, já preenchido. O dinheiro sai do caixa
// aberto agora; não pede o PIN de novo.
import { useEffect, useState } from 'react';
import {
  formatBRL,
  formatQuantity,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  RETURN_NOTE_MAX_LENGTH,
  RETURN_REASON_LABELS,
  RETURN_REASONS,
  reasonProblem,
  type PaymentMethod,
  type ReturnKind,
} from '@pdv/domain';
import { ApiError, apiGet, apiSend, errorText, SALE_TIMEOUT_MS } from '../../api/client.ts';
import type { CashStatus, Sale } from '../../api/types.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { OpenCashLink } from '../../components/OpenCashLink.tsx';
import { selectOnFocus } from '../../components/select-on-focus.ts';
import { newClientId } from '../../logic/pending-sale.ts';
import {
  cancelValue,
  chosenMethod,
  chosenUnits,
  isPack,
  parseRefundFields,
  refundFields,
  refundsForTotal,
  remainingOf,
  returnValue,
  suggestedRefunds,
  unitsProblem,
  type RefundFields,
  type ReturnAttempt,
} from '../../logic/return-form.ts';
import { amount } from '../../logic/text.ts';

/** Recusas que dizem que a página está velha: a janela fecha, e a venda é carregada de novo. */
const STALE = new Set([
  'SALE_CHANGED',
  'SALE_ALREADY_CANCELLED',
  'SALE_NOTHING_TO_RETURN',
  'RETURN_REQUEST_REUSED',
]);

/** O servidor respondeu que não: nada foi gravado. Sem resposta, não dá para saber. */
function isRefusal(failure: unknown): boolean {
  return failure instanceof ApiError && failure.status >= 400 && failure.status < 500;
}

export function ReturnDialog({
  sale,
  kind,
  onDone,
  onClose,
}: {
  sale: Sale;
  kind: ReturnKind;
  onDone: (sale: Sale, clientId: string) => void;
  /** `attempt`: um pedido que pode ter sido gravado, ou que a página velha fez recusar. */
  onClose: (attempt: ReturnAttempt | null) => void;
}) {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [restock, setRestock] = useState(true);
  const [units, setUnits] = useState<Record<number, string>>({});
  const [refunds, setRefunds] = useState<RefundFields>(() =>
    refundFields(suggestedRefunds(sale, kind, kind === 'cancellation' ? cancelValue(sale) : 0)),
  );
  const [chosen, setChosen] = useState<PaymentMethod | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  // O mesmo enquanto a janela estiver aberta: se a resposta se perder e a pessoa confirmar de
  // novo, o servidor devolve o que já gravou em vez de devolver duas vezes.
  const [clientId] = useState(() => newClientId());
  // Caixa fechado: avisa antes de a pessoa preencher tudo.
  const [cashClosed, setCashClosed] = useState(false);
  useEffect(() => {
    apiGet<CashStatus>('/api/cash/status')
      .then(({ open }) => {
        setCashClosed(open === null);
      })
      .catch(() => undefined);
  }, []);

  const value =
    kind === 'cancellation'
      ? { lines: [], totalCents: cancelValue(sale) }
      : returnValue(sale, chosenUnits(sale, units));

  const changeUnits = (lineNo: number, text: string): void => {
    const next = { ...units, [lineNo]: text };
    const { totalCents } = returnValue(sale, chosenUnits(sale, next));
    setUnits(next);
    setRefunds(refundsForTotal(sale, kind, totalCents, chosen));
    setError(null);
  };

  const submit = (): void => {
    if (sending || cashClosed) return;
    const badUnits = sale.items
      .map((item) => unitsProblem(item, units[item.lineNo] ?? ''))
      .find((problem) => problem !== null);
    const parsed = parseRefundFields(refunds, value.totalCents);
    const problem =
      badUnits ??
      (kind === 'return' && value.lines.length === 0 ? 'Digite quantos produtos voltam.' : null) ??
      reasonProblem(reason, note) ??
      (parsed.ok ? null : parsed.error);
    setError(problem);
    if (problem !== null || !parsed.ok) return;
    setSending(true);
    const body = {
      clientId,
      seenReturns: sale.returns.length,
      reason,
      note: note.trim() === '' ? null : note,
      restock,
      refunds: parsed.refunds,
      ...(kind === 'return'
        ? { lines: value.lines.map((line) => ({ lineNo: line.lineNo, qtyMilli: line.qtyMilli })) }
        : {}),
    };
    const action = kind === 'cancellation' ? 'cancel' : 'returns';
    // Como a venda, desiste cedo: reenviar não grava de novo, e a janela fica presa enquanto espera.
    apiSend<{ sale: Sale }>('POST', `/api/sales/${String(sale.id)}/${action}`, body, {
      timeoutMs: SALE_TIMEOUT_MS,
    })
      .then((response) => {
        onDone(response.sale, clientId);
      })
      .catch((failure: unknown) => {
        const text = errorText(failure, 'Não consegui registrar.');
        if (failure instanceof ApiError && STALE.has(failure.code)) {
          onClose({ clientId, refusal: text });
          return;
        }
        setSending(false);
        if (!isRefusal(failure)) setUnanswered(true);
        setError(text);
      });
  };

  const firstLine = sale.items.find((item) => remainingOf(item).qtyMilli > 0)?.lineNo;
  return (
    <Dialog
      title={kind === 'cancellation' ? 'Cancelar a venda?' : 'Devolver itens'}
      wide={kind === 'return'}
      busy={sending}
      error={error}
      actions={
        <button
          type="submit"
          className={kind === 'cancellation' ? 'danger' : 'primary'}
          disabled={sending || cashClosed}
        >
          {sending ? 'Registrando…' : kind === 'cancellation' ? 'Cancelar a venda' : 'Devolver'}
        </button>
      }
      onClose={() => {
        onClose(unanswered ? { clientId, refusal: null } : null);
      }}
      onSubmit={submit}
    >
      {cashClosed && (
        <p className="field-warning" role="alert">
          O caixa está fechado, e o dinheiro devolvido sai dele. <OpenCashLink />
        </p>
      )}
      {kind === 'return' && (
        <table className="table compact return-form">
          <thead>
            <tr>
              <th>Produto</th>
              <th className="money">Com o cliente</th>
              <th>Quantos voltam</th>
              <th className="money">Valor</th>
            </tr>
          </thead>
          <tbody>
            {sale.items.map((item) => {
              const remaining = remainingOf(item).qtyMilli;
              const line = value.lines.find((chosen) => chosen.lineNo === item.lineNo);
              const text = units[item.lineNo] ?? '';
              return (
                <tr key={item.lineNo}>
                  <td>
                    {item.description}
                    {isPack(item) && <small>Conte em unidades, não em embalagens</small>}
                  </td>
                  <td className="money">
                    {formatQuantity(remaining)}
                    {isPack(item) && (remaining === 1000 ? ' unidade' : ' unidades')}
                  </td>
                  <td>
                    <input
                      {...selectOnFocus}
                      inputMode="numeric"
                      aria-label={`Quantos voltam de ${item.description}`}
                      aria-invalid={unitsProblem(item, text) === null ? undefined : true}
                      disabled={remaining === 0}
                      autoFocus={item.lineNo === firstLine}
                      value={text}
                      onChange={(e) => {
                        changeUnits(item.lineNo, e.target.value);
                      }}
                    />
                  </td>
                  <td className="money">{line === undefined ? '—' : amount(line.refundCents)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="fields">
        <label>
          Motivo
          <select
            value={reason}
            autoFocus={kind === 'cancellation'}
            onChange={(e) => {
              setReason(e.target.value);
              setError(null);
            }}
          >
            <option value="">Escolha…</option>
            {RETURN_REASONS.map((item) => (
              <option key={item} value={item}>
                {RETURN_REASON_LABELS[item]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {reason === 'other' ? 'Qual?' : 'Observação (opcional)'}
          <input
            value={note}
            maxLength={RETURN_NOTE_MAX_LENGTH}
            onChange={(e) => {
              setNote(e.target.value);
              setError(null);
            }}
          />
        </label>
      </div>
      <label className="inline">
        <input
          type="checkbox"
          checked={restock}
          onChange={(e) => {
            setRestock(e.target.checked);
          }}
        />
        Volta para o estoque
      </label>
      {!restock && <p className="field-warning">Conta como perda: estragado, vencido ou aberto.</p>}
      <fieldset className="fees-box">
        <legend>Devolver {formatBRL(value.totalCents)} ao cliente em</legend>
        <div className="fees">
          {PAYMENT_METHODS.map((method) => (
            <label key={method}>
              {PAYMENT_METHOD_LABELS[method]}
              <input
                {...selectOnFocus}
                inputMode="decimal"
                placeholder="0,00"
                value={refunds[method]}
                onChange={(e) => {
                  const next = { ...refunds, [method]: e.target.value };
                  setRefunds(next);
                  setChosen(chosenMethod(next));
                  setError(null);
                }}
              />
            </label>
          ))}
        </div>
      </fieldset>
    </Dialog>
  );
}
