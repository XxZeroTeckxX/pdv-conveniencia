// Tela Produtos: preço, lucro, estoque e validade de cada produto numa lista só. Os
// filtros mostram o que pede ação. Ler um código abre o produto; um código de barras que
// ainda não existe abre o cadastro já com ele: é assim que se cadastra pelo leitor, sem
// planilha, com o cursor em qualquer lugar da tela.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  Link,
  NavigationType,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from 'react-router';
import { checkCode, storeDate } from '@pdv/domain';
import { ApiError, apiGet, errorText } from '../api/client.ts';
import type { AlertCounts, Category, Product, StockItem, StockPage } from '../api/types.ts';
import { ErrorMessage, LoadError, OkMessage } from '../components/Message.tsx';
import { MoreButton } from '../components/MoreButton.tsx';
import { useScanner } from '../components/scanner-context.ts';
import { ProductTabs } from '../components/Tabs.tsx';
import { useNotice } from '../components/useNotice.ts';
import { usePagedList, type ListPage } from '../components/usePagedList.ts';
import { useRefresh } from '../components/useRefresh.ts';
import { formatStock } from '../logic/labels.ts';
import {
  expiryNote,
  isAlertView,
  profitPercent,
  PRODUCT_VIEW_LABELS,
  productListParams,
  readProductView,
  soldWithoutStock,
  type ProductView,
} from '../logic/product-list.ts';
import { misreadText } from '../logic/sale-entry.ts';
import { STOCK_ALERTS } from '../logic/stock-alerts.ts';
import { amount } from '../logic/text.ts';

const PAGE = 50;
const idOf = (item: StockItem): number => item.productId;

/** Os filtros: os avisos só aparecem quando há algum produto neles. */
function ViewChips({
  view,
  counts,
  onChoose,
}: {
  view: ProductView;
  counts: AlertCounts | null;
  onChoose: (view: ProductView) => void;
}) {
  const views: ProductView[] = [
    'todos',
    ...STOCK_ALERTS.filter((alert) => alert === view || (counts?.[alert] ?? 0) > 0),
    'menor-lucro',
    'fora-de-linha',
  ];
  return (
    <div className="chips" role="group" aria-label="Mostrar">
      {views.map((item) => (
        <button
          key={item}
          type="button"
          aria-pressed={item === view}
          onClick={() => {
            onChoose(item);
          }}
        >
          {PRODUCT_VIEW_LABELS[item]}
          {isAlertView(item) && counts !== null && ` · ${String(counts[item])}`}
        </button>
      ))}
    </div>
  );
}

function ProductRow({ item, today }: { item: StockItem; today: string }) {
  const expiry = expiryNote(item, today);
  const missing = soldWithoutStock(item.pendingMilli);
  return (
    <tr className={item.active ? 'opens' : 'opens inactive'}>
      <td>
        <Link className="row-link" to={`/produtos/${String(item.productId)}`}>
          {item.name}
        </Link>
        <small>
          {item.categoryName ?? 'Sem categoria'}
          {!item.active && ' · Fora de linha'}
        </small>
        {missing !== null && <small className="negative">{missing}</small>}
      </td>
      <td className="money">{amount(item.priceCents)}</td>
      <td className="money">
        {item.marginBps === null ? (
          <span className="soft">Sem custo</span>
        ) : (
          <span className={item.marginBps < 0 ? 'badge red' : ''}>
            {profitPercent(item.priceCents, item.refCost)}
          </span>
        )}
      </td>
      <td className="money">
        <span
          className={
            item.balanceMilli < 0
              ? 'badge red'
              : item.alerts.includes('below_min')
                ? 'badge orange'
                : ''
          }
        >
          {formatStock(item.balanceMilli)}
        </span>
      </td>
      <td>
        <span
          className={
            expiry.tone === 'red' || expiry.tone === 'orange'
              ? `badge ${expiry.tone}`
              : (expiry.tone ?? '')
          }
        >
          {expiry.text}
        </span>
        {expiry.detail !== null && <small>{expiry.detail}</small>}
      </td>
    </tr>
  );
}

/**
 * Chegar de novo a esta tela, pelo menu ou voltando, começa do que o endereço diz: o texto da
 * busca ficava no campo, com a lista inteira embaixo. A própria tela só troca o
 * endereço no lugar (REPLACE), e isso não é chegar.
 */
export function ProductsScreen() {
  const { key } = useLocation();
  const arrived = useNavigationType() !== NavigationType.Replace;
  const [visit, setVisit] = useState(key);
  if (arrived && visit !== key) setVisit(key);
  return <ProductList key={visit} />;
}

function ProductList() {
  const navigate = useNavigate();
  const notice = useNotice();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = readProductView(searchParams.get('ver'));
  const categoryId = searchParams.get('categoria') ?? '';
  const [query, setQuery] = useState(() => searchParams.get('busca') ?? '');
  const [today, setToday] = useState(() => storeDate(new Date()));
  const [categories, setCategories] = useState<Category[]>([]);
  const [counts, setCounts] = useState<AlertCounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const loadCounts = useCallback((background: boolean) => {
    apiGet<{ counts: AlertCounts }>('/api/stock/alerts', { background })
      .then((response) => {
        setCounts(response.counts);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    searchRef.current?.focus();
    apiGet<{ categories: Category[] }>('/api/categories')
      .then((response) => {
        setCategories(response.categories);
      })
      .catch(() => undefined);
    loadCounts(false);
  }, [loadCounts]);

  /** Filtro, categoria e busca ficam no endereço: abrir um produto e voltar não os perde. */
  const setAddress = useCallback(
    (key: 'ver' | 'categoria' | 'busca', value: string) => {
      setSearchParams(
        (current) => {
          if (value === '') current.delete(key);
          else current.set(key, value);
          return current;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Espera a pessoa parar de digitar antes de buscar; ao abrir a tela ou trocar o filtro,
  // busca na hora.
  const [searched, setSearched] = useState(query);
  useEffect(() => {
    if (query === searched) return undefined;
    const timer = setTimeout(() => {
      setSearched(query);
      setAddress('busca', query.trim());
    }, 250);
    return () => {
      clearTimeout(timer);
    };
  }, [query, searched, setAddress]);

  const fetchPage = useCallback(
    async (cursor: number | null, background: boolean): Promise<ListPage<StockItem>> => {
      const offset = cursor ?? 0;
      const params = productListParams(view, searched, categoryId);
      params.set('limit', String(PAGE));
      params.set('offset', String(offset));
      const page = await apiGet<StockPage>(`/api/stock?${params.toString()}`, { background });
      const loaded = offset + page.items.length;
      return { ...page, next: loaded < page.total ? loaded : null };
    },
    [searched, categoryId, view],
  );
  const list = usePagedList('produtos', fetchPage, idOf, 'Não consegui carregar os produtos.');
  useRefresh(() => {
    setToday(storeDate(new Date()));
    list.refresh();
    loadCounts(true);
  });

  /**
   * Código cadastrado abre o produto; código de barras novo abre o cadastro com ele. O que foi
   * digitado pode ser só um nome: sem produto com esse código, a lista já diz o que achou.
   */
  const openByCode = (text: string, typed: boolean): void => {
    const checked = checkCode(text);
    if (!checked.ok) {
      // O QR Code da embalagem não abria nada, e a tela não dizia por quê.
      if (!typed) setScanMessage(misreadText(text));
      return;
    }
    setError(null);
    // Ao voltar, o campo está vazio, pronto para o próximo código.
    const open = (to: string): void => {
      setAddress('busca', '');
      void navigate(to);
    };
    apiGet<{ product: Product }>(`/api/products/by-code/${encodeURIComponent(checked.code)}`)
      .then(({ product }) => {
        open(`/produtos/${String(product.id)}`);
      })
      .catch((reason: unknown) => {
        if (!(reason instanceof ApiError) || reason.status !== 404) {
          setError(errorText(reason, 'Não consegui procurar o código.'));
        } else if (checked.kind === 'barcode') {
          open(`/produtos/novo?codigo=${encodeURIComponent(checked.code)}`);
        } else if (!typed) {
          setScanMessage(`Nenhum produto com o código ${checked.code}.`);
        }
      });
  };
  useScanner(({ code }) => {
    openByCode(code, false);
  });

  /** Enter no campo: busca já; se for um código, abre o produto. */
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const text = query.trim();
    if (query !== searched) {
      setSearched(query);
      setAddress('busca', text);
    }
    // Uma palavra só ("COCA350"), ou só números, com ou sem os espaços da embalagem.
    if (/^(\S+|[\d\s]+)$/.test(text)) openByCode(text, true);
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Produtos</h1>
        <div className="actions">
          <Link className="button" to="/entrada">
            Receber mercadoria
          </Link>
          <Link className="button primary" to="/produtos/novo">
            Novo produto
          </Link>
        </div>
      </div>
      <ProductTabs />
      <OkMessage text={notice} />
      <div className="stack">
        <div className="toolbar">
          <input
            ref={searchRef}
            className="grow"
            type="search"
            aria-label="Buscar produto"
            value={query}
            maxLength={100}
            placeholder="Busque pelo nome ou passe o leitor"
            onChange={(e) => {
              setQuery(e.target.value);
              setScanMessage(null);
              setError(null);
            }}
            onKeyDown={onSearchKey}
          />
          <select
            aria-label="Categoria"
            value={categoryId}
            onChange={(e) => {
              setAddress('categoria', e.target.value);
            }}
          >
            <option value="">Todas as categorias</option>
            <option value="none">Sem categoria</option>
            {categories.map((category) => (
              <option key={category.id} value={String(category.id)}>
                {category.name}
                {category.active ? '' : ' (fora de uso)'}
              </option>
            ))}
          </select>
        </div>
        <ViewChips
          view={view}
          counts={counts}
          onChoose={(next) => {
            setAddress('ver', next === 'todos' ? '' : next);
          }}
        />
        {view === 'negative' && (
          <p className="soft">
            Falta lançar a mercadoria em <Link to="/entrada">Entrada</Link>: o estoque se acerta
            sozinho. Ela já estava na loja? Abra o produto e use Corrigir quantidade.
          </p>
        )}
        {scanMessage !== null && <p className="soft">{scanMessage}</p>}
        <ErrorMessage text={error} />
        <LoadError text={list.error} onRetry={list.reload} />
      </div>
      {list.items !== null && (
        <section className="card flush">
          {list.items.length === 0 ? (
            <p className="soft centered">Nenhum produto encontrado.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Produto</th>
                  <th className="money">Preço</th>
                  <th className="money">Lucro</th>
                  <th className="money">Estoque</th>
                  <th>Validade</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((item) => (
                  <ProductRow key={item.productId} item={item} today={today} />
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      <MoreButton
        onMore={list.more}
        note={`${String(list.items?.length ?? 0)} de ${String(list.total ?? 0)}`}
      />
    </div>
  );
}
