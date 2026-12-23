// Categorias de produto: criar, mudar o nome e tirar de uso. Nada é apagado;
// o produto de uma categoria fora de uso continua nela.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { CATEGORY_NAME_MAX_LENGTH } from '@pdv/domain';
import { apiGet, apiSend, errorText } from '../api/client.ts';
import type { Category } from '../api/types.ts';
import { Dialog } from '../components/Dialog.tsx';
import { LoadError, OkMessage } from '../components/Message.tsx';
import { ProductTabs } from '../components/Tabs.tsx';
import { useRefresh } from '../components/useRefresh.ts';
import { count } from '../logic/text.ts';

function CategoryDialog({
  category,
  onDone,
  onClose,
}: {
  /** `null` = categoria nova. */
  category: Category | null;
  onDone: (text: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(category?.name ?? '');
  const [active, setActive] = useState(category?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const submit = (): void => {
    if (sending) return;
    setSending(true);
    // Só o que mudou aqui: o resto fica como está gravado, mesmo se outro computador mexeu.
    const request =
      category === null
        ? apiSend<{ category: Category }>('POST', '/api/categories', { name })
        : apiSend<{ category: Category }>('PATCH', `/api/categories/${String(category.id)}`, {
            ...(name === category.name ? {} : { name }),
            ...(active === category.active ? {} : { active }),
          });
    request
      .then(({ category: saved }) => {
        onDone(category === null ? `Categoria ${saved.name} criada.` : 'Salvo.');
      })
      .catch((reason: unknown) => {
        setSending(false);
        setError(errorText(reason, 'Não consegui salvar a categoria.'));
      });
  };

  return (
    <Dialog
      title={category === null ? 'Nova categoria' : 'Mudar categoria'}
      busy={sending}
      error={error}
      actions={
        <button type="submit" className="primary" disabled={sending || name.trim() === ''}>
          Salvar
        </button>
      }
      onClose={onClose}
      onSubmit={submit}
    >
      <label>
        Nome
        <input
          value={name}
          maxLength={CATEGORY_NAME_MAX_LENGTH}
          autoFocus
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
      </label>
      {category !== null && (
        <label className="inline">
          <input
            type="checkbox"
            checked={!active}
            onChange={(e) => {
              setActive(!e.target.checked);
            }}
          />
          Fora de uso (não aparece ao cadastrar produto)
        </label>
      )}
    </Dialog>
  );
}

export function CategoriesScreen() {
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Category | 'new' | null>(null);

  const load = useCallback((background: boolean) => {
    apiGet<{ categories: Category[] }>('/api/categories', { background })
      .then((response) => {
        setCategories(response.categories);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (!background) setError(errorText(reason, 'Não consegui carregar as categorias.'));
      });
  }, []);

  useEffect(() => {
    load(false);
  }, [load]);
  useRefresh(() => {
    load(true);
  });

  return (
    <div className="page">
      <div className="page-head">
        <h1>Produtos</h1>
        <button
          type="button"
          className="primary"
          onClick={() => {
            setEditing('new');
          }}
        >
          Nova categoria
        </button>
      </div>
      <ProductTabs />
      <OkMessage text={notice} />
      <LoadError
        text={error}
        onRetry={() => {
          load(false);
        }}
      />
      {categories !== null && (
        <section className="card flush">
          {categories.length === 0 ? (
            <p className="soft centered">Nenhuma categoria ainda.</p>
          ) : (
            <table className="table">
              <tbody>
                {categories.map((category) => (
                  <tr key={category.id} className={category.active ? '' : 'inactive'}>
                    <td>
                      <strong>{category.name}</strong>
                      {!category.active && <small>Fora de uso</small>}
                    </td>
                    <td className="money">
                      <Link to={`/produtos?categoria=${String(category.id)}`}>
                        {count(category.productCount, 'produto', 'produtos')}
                      </Link>
                    </td>
                    <td className="money">
                      <button
                        type="button"
                        className="link"
                        aria-label={`Mudar ${category.name}`}
                        onClick={() => {
                          setEditing(category);
                        }}
                      >
                        Mudar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      {editing !== null && (
        <CategoryDialog
          category={editing === 'new' ? null : editing}
          onDone={(text) => {
            setEditing(null);
            setNotice(text);
            load(false);
          }}
          onClose={() => {
            setEditing(null);
            load(true); // a categoria pode ter sido criada e a resposta, perdida
          }}
        />
      )}
    </div>
  );
}
