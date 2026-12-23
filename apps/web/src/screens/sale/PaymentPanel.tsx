// Pagamento da venda (F4): o valor digitado vai para a forma da tecla (F6 Dinheiro, F7 Pix,
// F8 Débito, F9 Crédito); em branco, ela completa o que falta. Enter finaliza quando o
// total está coberto; Esc volta ao carrinho. Os botões fazem o mesmo com o mouse. O total
// fica no bloco amarelo, acima deste painel.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  formatBRL,
  parseBRL,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  paymentStatus,
  type PaymentInput,
  type PaymentMethod,
} from '@pdv/domain';
import { amount } from '../../logic/text.ts';
import {
  NOT_A_VALUE,
  PAYMENT_KEY_OF,
  PAYMENT_KEYS,
  paymentSummary,
  setPayment,
} from '../../logic/sale-state.ts';
import { isTypingTag, shouldReclaimFocus } from '../../logic/focus.ts';

/** F6 e F7 ficam lado a lado: as duas no mesmo toque, vale a primeira. */
const SAME_TOUCH_MS = 300;

interface KeyLike {
  key: string;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export function PaymentPanel({
  totalCents,
  payments,
  notice,
  suspended = false,
  initialTyped = '',
  initialError = null,
  onPayments,
  onFinish,
  onBack,
}: {
  totalCents: number;
  payments: PaymentInput[];
  /** Aviso vindo de fora (ex.: preço atualizado pelo servidor). */
  notice: string | null;
  /** Outra janela por cima (troca rápida, F12): não puxa o foco nem trata teclas. */
  suspended?: boolean;
  /** O valor que a pessoa já tinha digitado antes de abrir o pagamento. */
  initialTyped?: string;
  /** Por que esse valor não valeu. */
  initialError?: string | null;
  onPayments: (payments: PaymentInput[]) => void;
  onFinish: () => void;
  onBack: () => void;
}) {
  const [typed, setTyped] = useState(initialTyped);
  const [error, setError] = useState(initialError);
  const inputRef = useRef<HTMLInputElement>(null);
  const markFirst = useRef(initialError !== null);
  /** Quando a última forma foi escolhida (ou o pagamento abriu, já com ela). */
  const chosenAt = useRef(0);
  /** A pessoa já viu o Enter avisar que a última tecla não valeu. */
  const warned = useRef(false);
  const status = paymentStatus(totalCents, payments);
  const covered = status.remainingCents === 0 && !status.nonCashExceeds;
  const summary = paymentSummary(totalCents, payments);

  useLayoutEffect(() => {
    if (!suspended) inputRef.current?.focus();
  });

  // O recusado já na abertura (F6 a F9 direto do carrinho) também: "3" e "5" viravam 35,00.
  useLayoutEffect(() => {
    if (markFirst.current) inputRef.current?.select();
    markFirst.current = false;
    chosenAt.current = performance.now();
  }, []);

  /** O valor recusado fica marcado: o número seguinte o troca, em vez de grudar nele. */
  const refuse = (text: string): void => {
    setError(text);
    warned.current = false;
    inputRef.current?.select();
  };

  const choose = (method: PaymentMethod): void => {
    let cents: number | null = null;
    if (typed.trim() !== '') {
      cents = parseBRL(typed);
      if (cents === null) {
        refuse(NOT_A_VALUE);
        return;
      }
    } else if (covered && performance.now() - chosenAt.current < SAME_TOUCH_MS) {
      return;
    }
    const result = setPayment(payments, method, cents, totalCents);
    if (!result.ok) {
      refuse(result.error);
      return;
    }
    chosenAt.current = performance.now();
    setError(null);
    setTyped('');
    onPayments(result.payments);
  };

  // As teclas tratadas aqui não seguem para a janela: o Esc que volta ao carrinho não pode
  // chegar às teclas do carrinho (que já estariam ligadas) e abrir o "Limpar a venda?".
  const handleKey = (event: KeyLike): void => {
    if (suspended) return;
    const method = PAYMENT_KEYS[event.key];
    if (method !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      choose(method);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (typed.trim() !== '') {
        setError('Escolha a forma: F6 a F9.');
      } else if (covered && error !== null && !warned.current) {
        // A última tecla não valeu: com pressa, o Enter concluía na forma errada.
        setError('A última tecla não mudou nada. Está certo? Tecle Enter de novo.');
        warned.current = true;
      } else if (covered) {
        onFinish();
      } else if (summary.kind === 'non-cash-exceeds') {
        setError('O Pix ou o cartão passou do total.');
      } else {
        setError(`Ainda faltam ${formatBRL(status.remainingCents)}.`);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onBack();
    }
  };

  // Foco perdido por um clique fora (no Total, na tabela): as teclas F6 a F9, Enter e Esc
  // continuam valendo, e a tecla de digitar e o clique devolvem o foco ao Valor.
  useEffect(() => {
    if (suspended) return;
    const onKey = (event: KeyboardEvent): void => {
      const input = inputRef.current;
      if (input === null || event.target === input) return;
      const tag = document.activeElement?.tagName;
      const lost = shouldReclaimFocus(event, tag);
      if (lost) input.focus();
      const handled =
        PAYMENT_KEYS[event.key] !== undefined || event.key === 'Enter' || event.key === 'Escape';
      if (handled && (lost || (event.key === 'Escape' && !isTypingTag(tag)))) handleKey(event);
    };
    const onPointerUp = (): void => {
      if (!isTypingTag(document.activeElement?.tagName)) inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerup', onPointerUp);
    };
  });

  const keepFocus = (event: { preventDefault: () => void }): void => {
    event.preventDefault();
  };

  return (
    <section className="card sale-payment" aria-label="Pagamento">
      <label className="sale-payment-input">
        Valor recebido
        <input
          ref={inputRef}
          inputMode="decimal"
          placeholder={status.remainingCents > 0 ? amount(status.remainingCents) : ''}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setError(null);
          }}
          onKeyDown={handleKey}
        />
      </label>
      <div className="sale-methods">
        {PAYMENT_METHODS.map((method) => {
          const used = payments.find((payment) => payment.method === method);
          return (
            <button
              key={method}
              type="button"
              className={used === undefined ? '' : 'primary'}
              aria-pressed={used !== undefined}
              // O clique não tira o foco do Valor; Tab + Enter no botão também vale.
              onMouseDown={keepFocus}
              onClick={() => {
                choose(method);
              }}
            >
              <span>
                {PAYMENT_METHOD_LABELS[method]}
                {used !== undefined && <span className="amount">{amount(used.amountCents)}</span>}
              </span>
              <kbd>{PAYMENT_KEY_OF[method]}</kbd>
            </button>
          );
        })}
      </div>
      {summary.kind === 'missing' && (
        <p className="sale-change missing">
          Falta <strong>{formatBRL(summary.cents)}</strong>
        </p>
      )}
      {summary.kind === 'change' && (
        <p className="sale-change">
          Troco <strong>{formatBRL(summary.cents)}</strong>
        </p>
      )}
      {summary.kind === 'non-cash-exceeds' && (
        <p className="field-warning" role="alert">
          O Pix ou o cartão passou {formatBRL(summary.cents)} do total. Tecle a forma de novo, sem
          valor, para acertar.
        </p>
      )}
      {notice !== null && (
        <p className="field-warning" role="alert">
          {notice}
        </p>
      )}
      {error !== null && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        className="primary big"
        disabled={!covered}
        onMouseDown={keepFocus}
        onClick={() => {
          handleKey({
            key: 'Enter',
            preventDefault: () => undefined,
            stopPropagation: () => undefined,
          });
        }}
      >
        Concluir venda <kbd>Enter</kbd>
      </button>
      <div className="card-header">
        <button type="button" onMouseDown={keepFocus} onClick={onBack}>
          Voltar <kbd>Esc</kbd>
        </button>
        {payments.length > 0 && (
          <small className="soft">
            {payments.length === 1 && covered ? (
              'Mudou? Tecle a outra forma.'
            ) : (
              <>
                Para tirar uma forma: <kbd>0</kbd> e a tecla dela
              </>
            )}
          </small>
        )}
      </div>
    </section>
  );
}
