// O estoque dentro da página do produto: quanto há, o que vence quando, e o que se faz
// com ele. Tem os próprios dados: mexer no estoque não apaga o que está digitado no cadastro.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  ADJUSTMENT_REASON_LABELS,
  formatDate,
  formatQuantity,
  MOVEMENT_TYPE_LABELS,
} from '@pdv/domain';
import { apiGet, errorText } from '../../api/client.ts';
import type { LotView, MovementView, Product, ProductStock } from '../../api/types.ts';
import { ErrorMessage, OkMessage } from '../../components/Message.tsx';
import { MoreButton } from '../../components/MoreButton.tsx';
import { usePagedList, type ListPage } from '../../components/usePagedList.ts';
import { formatSignedQty, formatStock } from '../../logic/labels.ts';
import { groupByExpiry, soldWithoutStock } from '../../logic/product-list.ts';
import { amount, dayAndTime } from '../../logic/text.ts';
import { useSingleUser } from '../../session/SessionContext.tsx';
import { CountDialog, ExpiredDialog, lotExpiry, RemoveDialog } from './StockDialogs.tsx';

const FAILURE = 'Não consegui carregar o estoque.';
const idOf = (movement: MovementView): number => movement.id;

/** `expired`: a validade em que a pessoa clicou em "Dar baixa". */
type OpenDialog = 'remove' | 'count' | { expired: string | null } | null;

export interface ProductStockData {
  stock: ProductStock | null;
  movements: MovementView[];
  /** Há movimentações mais antigas para buscar. */
  loadMore: (() => void) | null;
  error: string | null;
  reload: () => void;
  /** O mesmo, sozinha, sem contar como uso. */
  refresh: () => void;
}

export function useProductStock(productId: number | null): ProductStockData {
  const [stock, setStock] = useState<ProductStock | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fetchPage = useCallback(
    async (cursor: number | null, background: boolean): Promise<ListPage<MovementView>> => {
      if (productId === null) return { items: [], next: null };
      const params = new URLSearchParams({ limit: '50' });
      if (cursor !== null) params.set('beforeId', String(cursor));
      const page = await apiGet<{ movements: MovementView[]; nextBeforeId: number | null }>(
        `/api/stock/products/${String(productId)}/movements?${params.toString()}`,
        { background },
      );
      return { items: page.movements, next: page.nextBeforeId };
    },
    [productId],
  );
  const history = usePagedList('estoque', fetchPage, idOf, FAILURE);

  const loadStock = useCallback(
    (background: boolean) => {
      if (productId === null) return;
      apiGet<{ stock: ProductStock }>(`/api/stock/products/${String(productId)}`, { background })
        .then((response) => {
          setStock(response.stock);
          setError(null);
        })
        .catch((reason: unknown) => {
          if (!background) setError(errorText(reason, FAILURE));
        });
    },
    [productId],
  );

  useEffect(() => {
    loadStock(false);
  }, [loadStock]);

  return {
    stock,
    movements: history.items ?? [],
    loadMore: history.more,
    error: error ?? history.error,
    reload: () => {
      loadStock(false);
      history.reload();
    },
    refresh: () => {
      loadStock(true);
      history.refresh();
    },
  };
}

function LotRow({ lot, onExpired }: { lot: LotView; onExpired: () => void }) {
  return (
    <div className="kv">
      <span className={lot.status === 'expired' ? 'negative' : ''}>
        {lotExpiry(lot)}
        {lot.status === 'expired' && (
          <>
            {' '}
            <button type="button" className="link" onClick={onExpired}>
              Dar baixa
            </button>
          </>
        )}
      </span>
      <strong>{formatQuantity(lot.qtyMilli)}</strong>
    </div>
  );
}

/** O bloco amarelo: quanto há em estoque e as ações. */
export function StockPanel({ product, data }: { product: Product; data: ProductStockData }) {
  const { stock, error, reload } = data;
  const [dialog, setDialog] = useState<OpenDialog>(null);
  /** O que acabou de ser feito, o estoque que ficou, e o que a tela mostrava na hora. */
  const [last, setLast] = useState<{
    text: string;
    balanceMilli: number;
    before: ProductStock | null;
  } | null>(null);
  // "Em estoque agora: 25" ficava embaixo de "20" quando o outro computador vendia.
  const current = last?.before === stock || last?.balanceMilli === stock?.balanceMilli;

  const done = (text: string, balanceMilli: number): void => {
    setDialog(null);
    setLast({ text, balanceMilli, before: stock });
    reload();
  };
  const close = (): void => {
    setDialog(null);
  };

  if (stock === null) {
    return (
      <section className="tag">
        <p>Em estoque</p>
        <ErrorMessage text={error} />
      </section>
    );
  }

  const missing = soldWithoutStock(stock.pendingMilli);
  const low = product.active && stock.minStockMilli > 0 && stock.balanceMilli < stock.minStockMilli;
  const lots = groupByExpiry(stock.lots);
  // Sem data em nenhum, a lista só repetiria o número grande.
  const dated = lots.some((lot) => lot.expiryDate !== null);

  return (
    <>
      <section className="tag stack" aria-labelledby="stock-title">
        <div>
          <h2 id="stock-title">Em estoque</h2>
          <p className={stock.balanceMilli < 0 ? 'price medium negative' : 'price medium'}>
            {formatStock(stock.balanceMilli)}
          </p>
          {low && missing === null && (
            <p>
              <strong>Está acabando</strong> (aviso abaixo de {formatQuantity(stock.minStockMilli)})
            </p>
          )}
          {missing !== null && (
            <p>
              <strong>{missing}.</strong> Ao receber a mercadoria, o sistema acerta sozinho.
            </p>
          )}
        </div>
        {dated && (
          <div>
            {lots.map((lot) => (
              <LotRow
                key={lot.lotId}
                lot={lot}
                onExpired={() => {
                  setDialog({ expired: lot.expiryDate });
                }}
              />
            ))}
          </div>
        )}
        <OkMessage text={current ? (last?.text ?? null) : null} />
        <ErrorMessage text={error} />
        <div className="stack tight">
          {product.active && (
            <Link className="button" to={`/entrada?produto=${String(product.id)}`}>
              Receber mercadoria
            </Link>
          )}
          {stock.lots.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setDialog('remove');
              }}
            >
              Dar baixa
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setDialog('count');
            }}
          >
            Corrigir quantidade
          </button>
        </div>
      </section>
      {dialog === 'remove' && (
        <RemoveDialog
          productId={product.id}
          lots={stock.lots}
          onDone={done}
          onRefused={reload}
          onClose={close}
        />
      )}
      {dialog === 'count' && (
        <CountDialog
          product={product}
          stock={stock}
          onDone={done}
          onRefused={reload}
          onClose={close}
        />
      )}
      {dialog !== null && typeof dialog === 'object' && (
        <ExpiredDialog
          productId={product.id}
          lot={lots.find((lot) => lot.expiryDate === dialog.expired) ?? null}
          stock={stock}
          onDone={done}
          onRefused={reload}
          onCount={() => {
            setDialog('count');
          }}
          onClose={close}
        />
      )}
    </>
  );
}

/** Tudo o que entrou e saiu, do mais novo para o mais antigo. */
export function StockHistory({ data }: { data: ProductStockData }) {
  const singleUser = useSingleUser();
  const { movements, loadMore } = data;
  return (
    <details className="card">
      <summary>Entradas e saídas do estoque</summary>
      {movements.length === 0 ? (
        <p className="soft">Nada entrou nem saiu ainda.</p>
      ) : (
        <table className="table compact">
          <thead>
            <tr>
              <th>Quando</th>
              <th>O que foi</th>
              <th>Validade</th>
              <th className="money">Quantidade</th>
              <th className="money">Custo</th>
              {!singleUser && <th>Quem</th>}
            </tr>
          </thead>
          <tbody>
            {movements.map((movement) => {
              const what =
                movement.reason === null
                  ? MOVEMENT_TYPE_LABELS[movement.type]
                  : ADJUSTMENT_REASON_LABELS[movement.reason];
              return (
                <tr key={movement.id}>
                  <td className="nowrap">{dayAndTime(movement.at)}</td>
                  <td>
                    {movement.entryId === null ? (
                      what
                    ) : (
                      <Link to={`/entradas/${String(movement.entryId)}`}>{what}</Link>
                    )}
                    {movement.note !== null && <small>{movement.note}</small>}
                  </td>
                  <td>{movement.expiryDate === null ? '—' : formatDate(movement.expiryDate)}</td>
                  <td className="money">{formatSignedQty(movement.qtyMilli)}</td>
                  <td className="money">{amount(movement.costCents)}</td>
                  {!singleUser && <td className="who">{movement.actor}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <MoreButton onMore={loadMore} />
    </details>
  );
}
