// Procurar venda: por dia, por um produto vendido (nome ou código) ou pelo
// número. Clicar abre a venda, com devolver e cancelar. A busca fica no endereço: voltar da
// venda não a perde.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  formatBRL,
  formatDate,
  formatQuantity,
  isIsoDate,
  PAYMENT_METHOD_LABELS,
  RETURN_REASON_LABELS,
  type ReturnKind,
} from '@pdv/domain';
import { apiGet, errorText } from '../api/client.ts';
import type { Sale } from '../api/types.ts';
import { BackLink } from '../components/BackLink.tsx';
import { useCashStatus } from '../components/cash-status.ts';
import { DateInput } from '../components/DateInput.tsx';
import { ErrorMessage, LoadError, OkMessage } from '../components/Message.tsx';
import { MoreButton } from '../components/MoreButton.tsx';
import { useScanner } from '../components/scanner-context.ts';
import { SaleMark, SalesTable } from '../components/SalesTable.tsx';
import { selectOnFocus } from '../components/select-on-focus.ts';
import { CashTabs } from '../components/Tabs.tsx';
import {
  attemptNotice,
  canReturn,
  isPack,
  restockText,
  returnDoneText,
  returnedItems,
  salesDefaultDate,
  type ReturnAttempt,
} from '../logic/return-form.ts';
import { amount, momentInCash } from '../logic/text.ts';
import { parsePastDate } from '../logic/typed-date.ts';
import { useSingleUser } from '../session/SessionContext.tsx';
import { ReturnDialog } from './sale/ReturnDialog.tsx';
import { useSalesList } from './sale/useSalesList.ts';

interface Filters {
  /** `null`: todos os dias. */
  businessDate: string | null;
  product: string;
}

/** Lê a busca do endereço (`?dia=&produto=`); `null` quando ainda não há busca. */
function readFilters(params: URLSearchParams): Filters | null {
  const day = params.get('dia');
  if (day === null) return null;
  return {
    businessDate: isIsoDate(day) ? day : null,
    product: params.get('produto') ?? '',
  };
}

function sameFilters(a: Filters, b: Filters): boolean {
  return a.businessDate === b.businessDate && a.product === b.product;
}

/** O formulário fica na tela entre uma busca e outra: o cursor não sai do campo. */
function SearchForm({
  filters,
  today,
  round,
  onSearch,
}: {
  filters: Filters;
  today: string;
  /** Muda a cada busca com o mesmo filtro. */
  round: number;
  onSearch: (filters: Filters) => void;
}) {
  const navigate = useNavigate();
  const dateText = (day: string | null): string => (day === null ? '' : formatDate(day));
  const [shown, setShown] = useState(filters);
  const [date, setDate] = useState(() => dateText(filters.businessDate));
  const [product, setProduct] = useState(filters.product);
  const [number, setNumber] = useState('');
  const [error, setError] = useState<string | null>(null);
  const productRef = useRef<HTMLInputElement>(null);

  // A busca mudou fora daqui (leitor, voltar do navegador): os campos acompanham.
  if (!sameFilters(shown, filters)) {
    setShown(filters);
    setDate(dateText(filters.businessDate));
    setProduct(filters.product);
    setNumber('');
    setError(null);
  }

  // O texto procurado fica selecionado: digitar já troca a busca. Só depois de uma busca: a cada
  // consulta da tela, o que estava sendo digitado se marcava, e a tecla seguinte o apagava.
  useLayoutEffect(() => {
    if (document.activeElement === productRef.current) productRef.current?.select();
  }, [filters.businessDate, filters.product, round]);

  // O leitor procura as vendas do produto, com o cursor em qualquer campo.
  useScanner(({ code }) => {
    onSearch({ businessDate: filters.businessDate, product: code });
  });

  const parse = (text: string): string | null => parsePastDate(text, today);
  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    if (number.trim() !== '') {
      const id = Number(number.trim());
      if (Number.isSafeInteger(id) && id > 0) void navigate(`/vendas/${String(id)}`);
      else setError('Número da venda inválido.');
      return;
    }
    const text = date.trim();
    const businessDate = text === '' ? null : parse(text);
    if (text !== '' && businessDate === null) {
      setError(`A data "${text}" não existe. Use dd/mm/aaaa, ou deixe em branco para todos.`);
      return;
    }
    setError(null);
    onSearch({ businessDate, product: product.trim() });
  };

  return (
    <form className="stack" onSubmit={submit}>
      <div className="toolbar">
        <label>
          Dia
          <DateInput
            {...selectOnFocus}
            className="date-input"
            placeholder="Todos"
            value={date}
            parse={parse}
            onChange={setDate}
          />
        </label>
        <label className="grow">
          Produto vendido
          <input
            ref={productRef}
            autoFocus
            value={product}
            maxLength={100}
            placeholder="Nome ou código"
            onChange={(e) => {
              setProduct(e.target.value);
            }}
          />
        </label>
        <label>
          Ou o nº da venda
          <input
            className="date-input"
            inputMode="numeric"
            value={number}
            onChange={(e) => {
              setNumber(e.target.value);
            }}
          />
        </label>
        <button type="submit" className="primary">
          Procurar
        </button>
      </div>
      <ErrorMessage text={error} />
    </form>
  );
}

function Results({ filters, round }: { filters: Filters; round: number }) {
  const { businessDate, product } = filters;
  const params = new URLSearchParams();
  if (businessDate !== null) params.set('businessDate', businessDate);
  if (product !== '') params.set('product', product);
  const { items: sales, more, error, reload } = useSalesList(params.toString());

  // Procurar de novo com o mesmo filtro: pode ter venda nova, ou o servidor voltou.
  const lastRound = useRef(round);
  useEffect(() => {
    if (lastRound.current === round) return;
    lastRound.current = round;
    reload();
  }, [round, reload]);

  if (sales === null) return <LoadError text={error} onRetry={reload} />;
  return (
    <>
      <LoadError text={error} onRetry={reload} />
      {sales.length === 0 ? (
        <p className="soft">
          Nenhuma venda encontrada.
          {businessDate !== null &&
            ' A venda feita depois da meia-noite fica no dia em que o caixa abriu.'}
        </p>
      ) : (
        <section className="card flush" aria-label="Vendas encontradas">
          <SalesTable sales={sales} day={businessDate === null ? 'cash' : undefined} />
        </section>
      )}
      <MoreButton onMore={more} />
    </>
  );
}

export function SalesScreen() {
  const [params, setParams] = useSearchParams();
  const asked = readFilters(params);
  const { status } = useCashStatus();
  const [round, setRound] = useState(0);

  const today = status === null ? null : salesDefaultDate(status);
  const filters = today === null ? null : (asked ?? { businessDate: today, product: '' });
  return (
    <div className="page">
      <h1>Caixa</h1>
      <CashTabs />
      {filters !== null && today !== null && (
        <>
          <SearchForm
            filters={filters}
            today={today}
            round={round}
            onSearch={(next) => {
              if (sameFilters(next, filters)) setRound(round + 1);
              else setParams({ dia: next.businessDate ?? 'todos', produto: next.product });
            }}
          />
          <Results
            key={`${filters.businessDate ?? 'todos'}|${filters.product}`}
            filters={filters}
            round={round}
          />
        </>
      )}
    </div>
  );
}

function ReturnsCard({ sale }: { sale: Sale }) {
  const singleUser = useSingleUser();
  return (
    <section className="card" aria-labelledby="returns-title">
      <h2 id="returns-title">Devolvido</h2>
      {sale.returns.map((back) => (
        <div className="kv" key={back.id}>
          <span>
            {back.kind === 'cancellation' ? 'Venda cancelada' : returnedItems(sale, back)}
            <small>
              {momentInCash(back.businessDate, back.at)} · {RETURN_REASON_LABELS[back.reason]}
              {back.note !== null && ` (${back.note})`} · {restockText(back)}
              {!singleUser && ` · ${back.actor}`}
            </small>
          </span>
          <strong>
            {back.refunds.length === 0
              ? '—'
              : back.refunds
                  .map(
                    (refund) =>
                      `${PAYMENT_METHOD_LABELS[refund.method]} ${amount(refund.amountCents)}`,
                  )
                  .join(' · ')}
          </strong>
        </div>
      ))}
    </section>
  );
}

export function SaleDetailScreen() {
  const { id = '' } = useParams();
  const singleUser = useSingleUser();
  const [sale, setSale] = useState<Sale | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [dialog, setDialog] = useState<ReturnKind | null>(null);
  // Devolução sem resposta: enquanto a venda não for carregada de novo, não há o que mostrar.
  const [attempt, setAttempt] = useState<ReturnAttempt | null>(null);

  const load = useCallback(
    (after: ReturnAttempt | null): void => {
      apiGet<{ sale: Sale }>(`/api/sales/${id}`)
        .then((response) => {
          setSale(response.sale);
          setAttempt(null);
          if (after !== null) setNotice(attemptNotice(response.sale, after));
        })
        .catch((reason: unknown) => {
          setError(errorText(reason, 'Não consegui carregar a venda.'));
        });
    },
    [id],
  );
  useEffect(() => {
    load(null);
  }, [load]);

  if (error !== null) {
    return (
      <div className="page">
        <LoadError
          text={error}
          onRetry={() => {
            setError(null);
            load(attempt);
          }}
        />
        <Link to="/vendas">Procurar venda</Link>
      </div>
    );
  }
  if (sale === null) return <p className="soft centered">Carregando…</p>;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <BackLink to="/caixa" />
          <h1>Venda nº {sale.id}</h1>
          <p className="soft">
            {momentInCash(sale.businessDate, sale.at)}
            {!singleUser && ` · ${sale.actor}`} <SaleMark sale={sale} />
          </p>
        </div>
        {canReturn(sale) && (
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                setDialog('return');
              }}
            >
              Devolver itens
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                setDialog('cancellation');
              }}
            >
              Cancelar a venda
            </button>
          </div>
        )}
      </div>
      <OkMessage text={notice?.ok === true ? notice.text : null} />
      <ErrorMessage text={notice?.ok === false ? notice.text : null} />
      <section className="card" aria-label="Itens da venda">
        <table className="table">
          <thead>
            <tr>
              <th>Produto</th>
              <th className="money">Qtd.</th>
              <th className="money">Total</th>
            </tr>
          </thead>
          <tbody>
            {sale.items.map((item) => (
              <tr key={item.lineNo}>
                <td>
                  {item.description}
                  {item.returnedQtyMilli > 0 && (
                    <small>
                      Devolvido: {formatQuantity(item.returnedQtyMilli)} de{' '}
                      {formatQuantity(item.qtyMilli)}
                      {isPack(item) && ' unidades'}
                    </small>
                  )}
                </td>
                <td className="money">
                  {item.packs}
                  {item.qtyMilli !== item.packs * 1000 && (
                    <small>{formatQuantity(item.qtyMilli)} unidades</small>
                  )}
                </td>
                <td className="money">
                  {amount(item.grossCents)}
                  {item.discountCents > 0 && <small>combo {amount(-item.discountCents)}</small>}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {sale.promotions.map((promotion) => (
              <tr key={promotion.promotionId}>
                <td colSpan={2}>
                  Combo {promotion.name}
                  {promotion.times > 1 && ` × ${String(promotion.times)}`}
                </td>
                <td className="money">{amount(-promotion.discountCents)}</td>
              </tr>
            ))}
            <tr>
              <th colSpan={2}>Total</th>
              <th className="money">{formatBRL(sale.totalCents)}</th>
            </tr>
          </tfoot>
        </table>
        <p>
          Pago em{' '}
          {sale.payments
            .map(
              (payment) =>
                `${PAYMENT_METHOD_LABELS[payment.method]} ${formatBRL(payment.amountCents)}`,
            )
            .join(' + ')}
          {sale.changeCents > 0 && ` · troco ${formatBRL(sale.changeCents)}`}
        </p>
      </section>
      {sale.returns.length > 0 && <ReturnsCard sale={sale} />}
      {dialog !== null && (
        <ReturnDialog
          sale={sale}
          kind={dialog}
          onDone={(updated, clientId) => {
            const back = updated.returns.find((item) => item.clientId === clientId);
            setSale(updated);
            setDialog(null);
            setNotice(back === undefined ? null : { ok: true, text: returnDoneText(back) });
          }}
          onClose={(failed) => {
            setDialog(null);
            setNotice(null);
            if (failed === null) return;
            // Nunca volta para a página de antes: quem a via intacta fazia de novo.
            setSale(null);
            setAttempt(failed);
            load(failed);
          }}
        />
      )}
    </div>
  );
}
