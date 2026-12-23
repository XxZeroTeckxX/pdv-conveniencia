// As janelas do estoque de um produto: dar baixa no que se perdeu, quebrou ou venceu,
// e corrigir a quantidade depois de contar.
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  ADJUSTMENT_REASON_LABELS,
  countSurplus,
  formatDate,
  formatQuantity,
  parseDate,
  STOCK_NOTE_MAX_LENGTH,
  storeDate,
} from '@pdv/domain';
import { ApiError, apiSend, errorText } from '../../api/client.ts';
import type { AdjustmentResult, LotView, Product, ProductStock } from '../../api/types.ts';
import { DateInput } from '../../components/DateInput.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { enterStops } from '../../components/enter-stops.ts';
import { goToNamedField } from '../../components/select-on-focus.ts';
import { formatSignedQty, formatStock } from '../../logic/labels.ts';
import { newClientId } from '../../logic/pending-sale.ts';
import { groupByExpiry, soldWithoutStock } from '../../logic/product-list.ts';
import { dateProblem, farExpiryProblem } from '../../logic/typed-date.ts';
import { typedUnits, wholeProblem } from '../../logic/typed-number.ts';

const REMOVAL_REASONS = ['loss', 'breakage', 'expiry'] as const;
type RemovalReason = (typeof REMOVAL_REASONS)[number];

/** "Vence 30/06/2027", "Venceu 20/12/2026" ou "Sem validade". */
export function lotExpiry(lot: LotView): string {
  if (lot.expiryDate === null) return 'Sem validade';
  return `${lot.status === 'expired' ? 'Venceu' : 'Vence'} ${formatDate(lot.expiryDate)}`;
}

function NoteField({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  return (
    <label>
      Observação (opcional)
      <input
        value={value}
        maxLength={STOCK_NOTE_MAX_LENGTH}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    </label>
  );
}

/**
 * O pedido que ficou sem resposta vai de novo igual, enquanto a pessoa não muda nada: ele pode
 * ter sido gravado, e os números da tela, que já são os de depois, montariam outro.
 */
function useSameRequest() {
  const sent = useRef<{ typed: string; body: object } | null>(null);
  return {
    unanswered: (typed: readonly unknown[]): object | null =>
      sent.current?.typed === JSON.stringify(typed) ? sent.current.body : null,
    sending: (typed: readonly unknown[], body: object): void => {
      sent.current = { typed: JSON.stringify(typed), body };
    },
    failed: (failure: unknown): void => {
      const answered = !(failure instanceof ApiError) || failure.status !== 0;
      if (answered) sent.current = null;
    },
  };
}

function removedText(result: AdjustmentResult): string {
  return `Baixa feita. Em estoque agora: ${formatStock(result.balanceMilli)}.`;
}

interface DialogProps {
  /** `balanceMilli`: em estoque depois disto. */
  onDone: (text: string, balanceMilli: number) => void;
  /** O servidor recusou: os números da tela podem estar velhos. */
  onRefused: () => void;
  onClose: () => void;
}

/** Na escolha da validade: automático (vazio), sem validade ou a data. */
const NO_EXPIRY = 'sem-validade';

export function RemoveDialog({
  productId,
  lots,
  onDone,
  onRefused,
  onClose,
}: DialogProps & { productId: number; lots: readonly LotView[] }) {
  const [reason, setReason] = useState<RemovalReason | null>(null);
  const [from, setFrom] = useState('');
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Um clique só: o botão fica parado enquanto o pedido vai, e o identificador é o
  // mesmo enquanto a janela estiver aberta, para o reenvio não lançar de novo.
  const [sending, setSending] = useState(false);
  const [clientId] = useState(() => newClientId());
  const request = useSameRequest();
  const choices = groupByExpiry(lots);
  // Saiu do estoque com a janela aberta: a lista voltava a "Tanto faz", e o pedido ia com a
  // validade que não existe mais.
  const gone = from !== '' && !choices.some((lot) => (lot.expiryDate ?? NO_EXPIRY) === from);

  const submit = (): void => {
    if (sending) return;
    const typed = [reason, from, qty, note];
    let body = request.unanswered(typed);
    if (body === null) {
      const qtyMilli = typedUnits(qty);
      if (reason === null) {
        setError('Escolha o motivo.');
        return;
      }
      if (qtyMilli === null || qtyMilli === 0) {
        const ask = 'Digite quantas unidades saem.';
        setError(wholeProblem(qty, ask) ?? ask);
        goToNamedField('qty');
        return;
      }
      if (gone) {
        setFrom('');
        setError('A validade escolhida não está mais no estoque. Escolha de novo.');
        return;
      }
      body = {
        clientId,
        productId,
        reason,
        qtyMilli,
        ...(from === '' ? {} : { expiryDate: from === NO_EXPIRY ? null : from }),
        note: note.trim() === '' ? null : note,
      };
    }
    request.sending(typed, body);
    setSending(true);
    apiSend<{ result: AdjustmentResult }>('POST', '/api/stock/adjustments', body)
      .then(({ result }) => {
        onDone(removedText(result), result.balanceMilli);
      })
      .catch((failure: unknown) => {
        request.failed(failure);
        setSending(false);
        setError(errorText(failure, 'Não consegui dar baixa.'));
        onRefused();
      });
  };

  return (
    <Dialog
      title="Dar baixa"
      busy={sending}
      error={error}
      actions={
        <button type="submit" className="primary" disabled={sending}>
          {sending ? 'Registrando…' : 'Dar baixa'}
        </button>
      }
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="chips" role="group" aria-label="Motivo">
        {REMOVAL_REASONS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={reason === value}
            onClick={() => {
              setReason(value);
              setError(null);
            }}
          >
            {ADJUSTMENT_REASON_LABELS[value]}
          </button>
        ))}
      </div>
      <label>
        Quantas unidades saem
        <input
          data-field="qty"
          inputMode="numeric"
          value={qty}
          autoFocus
          onChange={(e) => {
            setQty(e.target.value);
            setError(null);
          }}
        />
      </label>
      {lots.some((lot) => lot.expiryDate !== null) && (
        <label>
          De qual validade
          <select
            value={gone ? '' : from}
            onChange={(e) => {
              setFrom(e.target.value);
              setError(null);
            }}
          >
            <option value="">Tanto faz: primeiro o vencido, depois o que vence antes</option>
            {choices.map((lot) => (
              <option key={lot.lotId} value={lot.expiryDate ?? NO_EXPIRY}>
                {lotExpiry(lot)} · {formatQuantity(lot.qtyMilli)} em estoque
              </option>
            ))}
          </select>
        </label>
      )}
      <NoteField value={note} onChange={setNote} />
    </Dialog>
  );
}

/** O que dizer depois da contagem. */
function countedText({ changeMilli, opening }: AdjustmentResult): string {
  if (changeMilli === 0) return 'A quantidade já estava certa.';
  const done = `Quantidade corrigida (${formatSignedQty(changeMilli)}).`;
  if (!opening) return done;
  return changeMilli > 0
    ? `${done} É o estoque que a loja já tinha: não conta como lucro.`
    : `${done} Acerta a primeira contagem: não conta como perda.`;
}

/** "Vão entrar 3." / "Vão sair 2." / "É o que o sistema tem." / "Vai ficar com 6." */
function countText(countedMilli: number, balanceMilli: number): string {
  // Do negativo, "vão entrar 18" (contou 6, tinha −12) só confundiria.
  if (balanceMilli < 0) return `Vai ficar com ${formatQuantity(countedMilli)}.`;
  const changeMilli = countedMilli - balanceMilli;
  if (changeMilli === 0) return 'É o que o sistema tem.';
  const units = formatQuantity(Math.abs(changeMilli));
  const one = Math.abs(changeMilli) === 1000;
  if (changeMilli > 0) return `${one ? 'Vai' : 'Vão'} entrar ${units}.`;
  return `${one ? 'Vai' : 'Vão'} sair ${units}.`;
}

export function CountDialog({
  product,
  stock,
  onDone,
  onRefused,
  onClose,
}: DialogProps & { product: Product; stock: ProductStock }) {
  const [counted, setCounted] = useState('');
  const [expiry, setExpiry] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [clientId] = useState(() => newClientId());
  const request = useSameRequest();
  // O que a pessoa viu ao abrir vai no pedido, mesmo que o número da tela mude enquanto ela
  // conta: a conta feita sobre o número velho não pode passar por feita sobre o novo.
  const [seen, setSeen] = useState(stock.balanceMilli);
  const countedMilli = typedUnits(counted);
  // A mesma conta do servidor: o vendido sem estoque sai antes dos lotes.
  const inLots = stock.lots.reduce((sum, lot) => sum + lot.qtyMilli, 0);
  const surplus =
    countedMilli === null ? 0 : countSurplus(countedMilli, inLots, stock.pendingMilli);

  const submit = (): void => {
    if (sending) return;
    const typed = [counted, expiry, note];
    let body = request.unanswered(typed);
    if (body === null) {
      if (countedMilli === null) {
        setError(wholeProblem(counted, 'Digite quantas unidades você contou.'));
        goToNamedField('counted');
        return;
      }
      const dated = product.tracksExpiry && surplus > 0;
      const problem = dated
        ? (dateProblem(expiry, 'Digite a validade das unidades a mais (dd/mm/aaaa).') ??
          farExpiryProblem(expiry, storeDate(new Date())))
        : null;
      if (problem !== null) {
        setError(problem);
        goToNamedField('expiry');
        return;
      }
      body = {
        clientId,
        productId: product.id,
        countedQtyMilli: countedMilli,
        expectedBalanceMilli: seen,
        expiryDate: dated ? parseDate(expiry) : null,
        note: note.trim() === '' ? null : note,
      };
    }
    request.sending(typed, body);
    setSending(true);
    apiSend<{ result: AdjustmentResult }>('POST', '/api/stock/counts', body)
      .then(({ result }) => {
        onDone(countedText(result), result.balanceMilli);
      })
      .catch((failure: unknown) => {
        request.failed(failure);
        // Avisada da mudança, a pessoa confere, e a próxima tentativa parte do número de agora.
        const now = failure instanceof ApiError ? failure.details?.balanceMilli : undefined;
        if (typeof now === 'number') setSeen(now);
        setSending(false);
        setError(errorText(failure, 'Não consegui corrigir a quantidade.'));
        onRefused();
      });
  };

  return (
    <Dialog
      title="Corrigir quantidade"
      busy={sending}
      error={error}
      actions={
        <button type="submit" className="primary" disabled={sending}>
          {sending ? 'Registrando…' : 'Corrigir'}
        </button>
      }
      onClose={onClose}
      onSubmit={submit}
    >
      <p>
        O sistema tem <strong>{formatStock(stock.balanceMilli)}</strong>. Conte o que há na loja e
        digite aqui.
      </p>
      {/* A contagem entrou e só a resposta se perdeu: quem mudou foi ela mesma. */}
      {stock.balanceMilli !== seen && stock.balanceMilli !== countedMilli && (
        <p className="field-warning" role="alert">
          Mudou enquanto você contava: tinha {formatQuantity(seen)} e agora tem{' '}
          {formatQuantity(stock.balanceMilli)}. Confira a prateleira.
        </p>
      )}
      <label>
        Quantidade contada
        <input
          data-field="counted"
          inputMode="numeric"
          value={counted}
          autoFocus
          onChange={(e) => {
            setCounted(e.target.value);
            setError(null);
          }}
        />
      </label>
      {countedMilli !== null && (
        <p className="soft">{countText(countedMilli, stock.balanceMilli)}</p>
      )}
      {surplus > 0 && (
        <p className="soft">
          Chegou agora? Use{' '}
          <Link to={`/entrada?produto=${String(product.id)}`}>Receber mercadoria</Link>, com o custo
          da nota.
          {product.refCost === 0 && ' Já estava na loja? Digite depois o custo no cadastro.'}
        </p>
      )}
      {product.tracksExpiry && surplus > 0 && (
        <label>
          Validade {surplus === 1000 ? 'da unidade' : `das ${formatQuantity(surplus)} unidades`} a
          mais
          <DateInput
            {...enterStops}
            data-field="expiry"
            value={expiry}
            onChange={(text) => {
              setExpiry(text);
              setError(null);
            }}
          />
        </label>
      )}
      <NoteField value={note} onChange={setNote} />
    </Dialog>
  );
}

/**
 * O vencido sai inteiro, num clique. Se parte dele já pode ter sido vendida (o vendido sem
 * estoque), a baixa inteira deixaria o estoque negativo: a janela diz o que fazer.
 * `lot`: o vencido como está agora; vazio se já saiu do estoque com a janela aberta.
 */
export function ExpiredDialog({
  productId,
  lot,
  stock,
  onDone,
  onRefused,
  onCount,
  onClose,
}: DialogProps & {
  productId: number;
  lot: LotView | null;
  stock: ProductStock;
  onCount: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false); // um clique só, como acima
  const [clientId] = useState(() => newClientId());

  // A baixa foi feita e só a resposta se perdeu, ou outro computador já a fez.
  if (lot === null) {
    return (
      <Dialog title="Dar baixa no vencido?" actions={null} backLabel="Fechar" onClose={onClose}>
        <p>Já saiu do estoque: não há mais nada com essa validade.</p>
      </Dialog>
    );
  }

  const one = lot.qtyMilli === 1000;
  const what = (
    <>
      <strong>
        {formatQuantity(lot.qtyMilli)} {one ? 'unidade' : 'unidades'}
      </strong>{' '}
      com validade {lot.expiryDate === null ? '' : formatDate(lot.expiryDate)}
    </>
  );

  const confirm = (): void => {
    if (sending) return;
    setSending(true);
    apiSend<{ result: AdjustmentResult }>('POST', '/api/stock/adjustments', {
      clientId,
      productId,
      reason: 'expiry',
      qtyMilli: lot.qtyMilli,
      expiryDate: lot.expiryDate,
      note: null,
    })
      .then(({ result }) => {
        onDone(removedText(result), result.balanceMilli);
      })
      .catch((failure: unknown) => {
        setSending(false);
        setError(errorText(failure, 'Não consegui dar baixa.'));
        onRefused();
      });
  };

  const missing = soldWithoutStock(stock.pendingMilli);
  if (missing !== null && lot.qtyMilli > stock.balanceMilli) {
    return (
      <Dialog
        title="Conte antes de dar baixa"
        error={error}
        actions={
          <>
            <button type="button" className="primary" onClick={onCount}>
              Corrigir quantidade
            </button>
            <Link className="button" to={`/entrada?produto=${String(productId)}`}>
              Receber mercadoria
            </Link>
          </>
        }
        onClose={onClose}
      >
        <p>
          O sistema tem {what}, mas há {missing}.
        </p>
        <p>
          Se saíram destas, use Corrigir quantidade e digite o que sobrou para vender. Se eram de
          uma entrega que falta lançar, receba a mercadoria primeiro.
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Dar baixa no vencido?"
      busy={sending}
      error={error}
      actions={
        <button type="button" className="danger" disabled={sending} onClick={confirm}>
          {sending ? 'Registrando…' : 'Dar baixa'}
        </button>
      }
      onClose={onClose}
    >
      <p>
        {one ? 'Sai' : 'Saem'} do estoque {what}.
      </p>
    </Dialog>
  );
}
