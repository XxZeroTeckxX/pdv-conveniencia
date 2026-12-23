// Busca por nome na venda (F2): no catálogo da memória, sem esperar a rede. Setas escolhem,
// Enter põe no carrinho, Esc volta. O leitor passado com a busca aberta vale como na venda: a
// janela fecha e o produto entra. Um código digitado aqui também vale como a leitura:
// o fardo entra como fardo, com o preço dele. A busca começa com o que já estava no
// campo da venda: "3*" vale para o produto escolhido, e um nome já vem escrito.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { apiGet } from '../../api/client.ts';
import type { ProductPage } from '../../api/types.ts';
import { Overlay } from '../../components/Overlay.tsx';
import type { CatalogIndex, CatalogProduct } from '../../logic/catalog.ts';
import { lineFromSearch, QUANTITY_HINT, splitQuantity } from '../../logic/sale-entry.ts';
import { amount } from '../../logic/text.ts';

/** Quantos aparecem de uma vez; a tela diz quando há mais. */
const MAX_SHOWN = 50;
const INACTIVE_DELAY_MS = 300;

/** Nada à venda com esse nome: pode ser um produto fora de linha. */
function useInactiveNames(name: string, enabled: boolean): string[] {
  const [found, setFound] = useState<{ name: string; names: string[] } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const query = encodeURIComponent(name.slice(0, 100));
      apiGet<ProductPage>(`/api/products?q=${query}&status=inactive&limit=3`)
        .then((page) => {
          if (!cancelled) setFound({ name, names: page.products.map((product) => product.name) });
        })
        .catch(() => undefined);
    }, INACTIVE_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [name, enabled]);
  return enabled && found?.name === name ? found.names : [];
}

export function SearchDialog({
  catalog,
  initial,
  onPick,
  onClose,
}: {
  catalog: CatalogIndex;
  /** O que já estava digitado no campo da venda. */
  initial: string;
  /** O produto escolhido e o texto da busca (que pode ter a quantidade ou ser um código). */
  onPick: (product: CatalogProduct, query: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(initial);
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { packs, rest } = splitQuantity(query);
  const found = packs === null ? [] : catalog.search(rest);
  const results = found.slice(0, MAX_SHOWN);
  const inactive = useInactiveNames(rest, rest !== '' && packs !== null && found.length === 0);

  // O nome que veio do campo fica marcado: digitar de novo troca, em vez de juntar. O "3*" fica.
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.setSelectionRange(splitQuantity(initial).start, initial.length);
  }, [initial]);

  // A escolhida sempre à vista: da 9ª em diante, o Enter vendia sem a pessoa ver.
  useEffect(() => {
    list.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }, [selected, query]);

  // As teclas tratadas aqui não seguem para a janela, onde estão as teclas do carrinho.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      setSelected((current) => Math.max(0, Math.min(current + 1, results.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      setSelected((current) => Math.max(current - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      const product = results[selected];
      if (product !== undefined) onPick(product, query);
    } else if (event.key === 'F2') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <Overlay label="Buscar produto" onEscape={onClose} onScan={() => false}>
      <div className="card form sale-search">
        <h2>Buscar pelo nome</h2>
        <input
          ref={input}
          aria-label="Nome do produto"
          placeholder="Digite um pedaço do nome"
          autoComplete="off"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={onKeyDown}
        />
        {packs === null && (
          <p className="form-error" role="alert">
            {QUANTITY_HINT}
          </p>
        )}
        {rest !== '' && packs !== null && found.length === 0 && (
          <p className="soft" role="status">
            {inactive.length === 0
              ? 'Nenhum produto com esse nome.'
              : `${inactive.join(', ')} ${inactive.length === 1 ? 'está' : 'estão'} fora de linha. ` +
                'Para vender de novo, desmarque “Fora de linha” em Produtos.'}
          </p>
        )}
        {results.length > 0 && (
          <ul
            ref={list}
            className="sale-search-results"
            role="listbox"
            aria-label="Produtos encontrados"
          >
            {results.map((product, index) => {
              // Com um código, a linha mostra a embalagem e o preço que vão entrar.
              const pick = lineFromSearch(catalog, query, product);
              return (
                <li
                  key={product.id}
                  role="option"
                  aria-selected={index === selected}
                  className={index === selected ? 'selected' : ''}
                  onClick={() => {
                    onPick(product, query);
                  }}
                >
                  <span>
                    {pick.packs > 1 && `${String(pick.packs)} × `}
                    {pick.line.description}
                  </span>
                  <span className="money">{amount(pick.line.unitPriceCents * pick.packs)}</span>
                </li>
              );
            })}
          </ul>
        )}
        {found.length > results.length && (
          <p className="soft">
            Há {found.length} com esse nome, e aparecem os {results.length} primeiros. Digite mais
            um pedaço.
          </p>
        )}
        <div className="card-header">
          <button type="button" onClick={onClose}>
            Voltar <kbd>Esc</kbd>
          </button>
          <span className="soft">
            <kbd>↑</kbd> <kbd>↓</kbd> e <kbd>Enter</kbd> para escolher
          </span>
        </div>
      </div>
    </Overlay>
  );
}
