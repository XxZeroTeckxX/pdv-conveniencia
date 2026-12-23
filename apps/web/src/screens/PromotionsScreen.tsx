// Combos: lista e cadastro. Na venda, o caixa aplica sozinho a combinação de
// combos que dá o menor total para o cliente.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { MAX_PROMOTION_GROUPS, PROMOTION_NAME_MAX_LENGTH } from '@pdv/domain';
import { ApiError, apiGet, apiSend, errorText } from '../api/client.ts';
import type { Product, ProductCode, ProductPage, PromotionView } from '../api/types.ts';
import { BackLink } from '../components/BackLink.tsx';
import { enterGoesOn, enterStops } from '../components/enter-stops.ts';
import { ErrorMessage, LoadError, OkMessage } from '../components/Message.tsx';
import { useScanner } from '../components/scanner-context.ts';
import { goToNamedField, selectOnFocus } from '../components/select-on-focus.ts';
import { ProductTabs } from '../components/Tabs.tsx';
import { useUnsavedWork } from '../components/unsaved-work.ts';
import { useNotice } from '../components/useNotice.ts';
import { useRefresh } from '../components/useRefresh.ts';
import { clashText, savedText } from '../logic/form-merge.ts';
import { newClientId } from '../logic/pending-sale.ts';
import {
  addGroup,
  addGroupProduct,
  buildCombo,
  comboFormFrom,
  comboItemsText,
  comboPreview,
  comboStopped,
  emptyComboForm,
  groupField,
  mergeComboForm,
  removeGroup,
  removeGroupProduct,
  sameComboForm,
  setGroupUnits,
  type ComboForm,
  type ComboGroupForm,
  type ComboPreview,
  type ComboProduct,
} from '../logic/promotion-form.ts';
import { amount } from '../logic/text.ts';

function separateText(view: PromotionView): string {
  const range = view.normalRange;
  if (range === null) return '—';
  return range.minCents === range.maxCents
    ? amount(range.minCents)
    : `${amount(range.minCents)} a ${amount(range.maxCents)}`;
}

export function PromotionsScreen() {
  const notice = useNotice();
  const [promotions, setPromotions] = useState<PromotionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((background: boolean) => {
    apiGet<{ promotions: PromotionView[] }>('/api/promotions', { background })
      .then((response) => {
        setPromotions(response.promotions);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (!background) setError(errorText(reason, 'Não consegui carregar os combos.'));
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
        <Link className="button primary" to="/combos/novo">
          Novo combo
        </Link>
      </div>
      <ProductTabs />
      <OkMessage text={notice} />
      <LoadError
        text={error}
        onRetry={() => {
          load(false);
        }}
      />
      {promotions !== null && (
        <section className="card flush">
          {promotions.length === 0 ? (
            <p className="soft centered">Nenhum combo ainda.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Combo</th>
                  <th className="money">Separados</th>
                  <th className="money">No combo</th>
                </tr>
              </thead>
              <tbody>
                {promotions.map((promotion) => (
                  <tr key={promotion.id} className={promotion.active ? 'opens' : 'opens inactive'}>
                    <td>
                      <Link className="row-link" to={`/combos/${String(promotion.id)}`}>
                        {promotion.name}
                      </Link>
                      <small>
                        {comboItemsText(promotion.groups)}
                        {!promotion.active && ' · Não está valendo'}
                      </small>
                      {promotion.active && comboStopped(promotion.groups) !== null && (
                        <small className="field-warning">{comboStopped(promotion.groups)}</small>
                      )}
                    </td>
                    <td className="money">{separateText(promotion)}</td>
                    <td className="money">
                      <strong>{amount(promotion.priceCents)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      <p className="soft">
        O desconto entra sozinho na venda. Fardo com preço próprio não entra em combo.
      </p>
    </div>
  );
}

function toComboProduct(product: {
  id: number;
  name: string;
  priceCents: number;
  active: boolean;
}): ComboProduct {
  return {
    id: product.id,
    name: product.name,
    priceCents: product.priceCents,
    active: product.active,
  };
}

/** Quantos produtos a busca do item mostra; a tela diz quando há mais. */
const MAX_CHOICES = 30;

function choicesText(text: string, page: ProductPage): string {
  if (page.total === 0) return `Nenhum produto com "${text}".`;
  if (page.total > page.products.length) {
    return (
      `Há ${String(page.total)} com esse nome, e aparecem os ${String(page.products.length)} ` +
      'primeiros. Digite mais um pedaço.'
    );
  }
  return 'Escolha um ou mais (qualquer um deles serve):';
}

/** Um item do combo: quantidade e os produtos que servem, com a busca para pôr mais um. */
function GroupEditor({
  index,
  group,
  removable,
  firstEmpty,
  autoFocus,
  onUnits,
  onAdd,
  onRemoveProduct,
  onRemove,
}: {
  index: number;
  group: ComboGroupForm;
  removable: boolean;
  /** O primeiro item ainda sem produto: recebe a leitura feita fora dos itens. */
  firstEmpty: boolean;
  /** Acabou de entrar pelo "Adicionar item": o cursor vem para ele. */
  autoFocus: boolean;
  onUnits: (units: string) => void;
  onAdd: (product: ComboProduct) => void;
  onRemoveProduct: (productId: number) => void;
  onRemove: () => void;
}) {
  const [query, setQuery] = useState('');
  const [choices, setChoices] = useState<ProductPage['products'] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const boxRef = useRef<HTMLFieldSetElement>(null);
  const answerRef = useRef<HTMLDivElement>(null);

  // No segundo item, a resposta saía embaixo da tela, e parecia que nada tinha havido.
  useEffect(() => {
    if (message !== null) answerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [message, choices]);
  const chosen = group.products.length;
  const shown = useRef(chosen);
  useEffect(() => {
    if (chosen > shown.current && message === null) {
      boxRef.current?.scrollIntoView({ block: 'nearest' });
    }
    shown.current = chosen;
  }, [chosen, message]);

  /** Pelo código lido: entra e o campo fica pronto para o próximo. */
  const addScanned = (product: ComboProduct): void => {
    onAdd(product);
    setQuery('');
    setChoices(null);
    setMessage(null);
  };

  /** O código cadastrado entra direto; senão, busca pelo nome. */
  const lookUp = (text: string): void => {
    apiGet<{ product: Product; code: ProductCode }>(
      `/api/products/by-code/${encodeURIComponent(text)}`,
    )
      .then(({ product }) => {
        addScanned(toComboProduct(product));
      })
      .catch((reason: unknown) => {
        if (!(reason instanceof ApiError) || reason.status !== 404) {
          setMessage(errorText(reason, 'Não consegui procurar o código.'));
          return;
        }
        const url = `/api/products?q=${encodeURIComponent(text)}&limit=${String(MAX_CHOICES)}`;
        apiGet<ProductPage>(`${url}&status=active`)
          .then((page) => {
            setChoices(page.products);
            setMessage(choicesText(text, page));
          })
          .catch((searchError: unknown) => {
            setMessage(errorText(searchError, 'Não consegui buscar o produto.'));
          });
      });
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const text = query.trim();
    if (text !== '') lookUp(text);
  };

  // A leitura é do item em que o cursor está. Antes, com o cursor no nome do combo, ela
  // mudava o nome e o Enter do leitor salvava.
  useScanner(({ code }) => {
    const box = document.activeElement?.closest('.combo-group') ?? null;
    if (box === null ? !firstEmpty : box !== boxRef.current) return false;
    lookUp(code);
    return undefined;
  });

  return (
    <fieldset className="combo-group" ref={boxRef}>
      <legend>Item {index + 1}</legend>
      <div className="combo-group-head">
        <label className="inline">
          Quantidade
          <input
            className="combo-units"
            inputMode="numeric"
            aria-label={`Quantidade do item ${String(index + 1)}`}
            data-field={groupField(group, 'units')}
            value={group.units}
            {...selectOnFocus}
            onChange={(e) => {
              onUnits(e.target.value);
            }}
          />
        </label>
        {removable && (
          <button type="button" onClick={onRemove}>
            Tirar item
          </button>
        )}
      </div>
      {group.products.length > 0 && (
        <ul className="combo-products">
          {group.products.map((product, position) => (
            <li key={product.id}>
              {position > 0 && <span className="soft">ou </span>}
              {product.name} <span className="soft">{amount(product.priceCents)}</span>
              {!product.active && <span className="badge red">Fora de linha</span>}
              <button
                type="button"
                className="link"
                aria-label={`Tirar ${product.name} do item ${String(index + 1)}`}
                onClick={() => {
                  onRemoveProduct(product.id);
                }}
              >
                Tirar
              </button>
            </li>
          ))}
        </ul>
      )}
      <label>
        {group.products.length === 0 ? 'Produto' : 'Ou este também serve'}
        <input
          {...(group.products.length === 0 ? enterStops : {})}
          data-field={groupField(group, 'search')}
          value={query}
          maxLength={100}
          autoFocus={autoFocus}
          placeholder="Passe o leitor ou digite o nome e Enter"
          onChange={(e) => {
            setQuery(e.target.value);
          }}
          onKeyDown={onSearchKey}
        />
      </label>
      {message !== null && (
        <div className="stack" ref={answerRef}>
          <p className="soft">{message}</p>
          {choices !== null && choices.length > 0 && (
            <div className="actions">
              {choices.map((product) => (
                <button
                  key={product.id}
                  type="button"
                  // A lista fica aberta: dá para escolher vários sabores do mesmo item.
                  disabled={group.products.some((item) => item.id === product.id)}
                  onClick={() => {
                    onAdd(toComboProduct(product));
                  }}
                >
                  {product.name} <span className="soft">{amount(product.priceCents)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** O que o cliente economiza, pelos preços de hoje. */
function PreviewPanel({ preview }: { preview: ComboPreview | null }) {
  return (
    <section className="tag stack" aria-label="Desconto do combo">
      {preview === null ? (
        <p>Escolha os produtos para ver o desconto.</p>
      ) : (
        <>
          <div>
            <p>Comprando separado</p>
            <p>
              <strong>{preview.separate}</strong>
            </p>
          </div>
          {preview.saving !== null && (
            <div>
              <p>O cliente economiza</p>
              <p className="saving">{preview.saving}</p>
            </div>
          )}
          {preview.warning !== null && (
            <p>
              <strong>{preview.warning}</strong>
            </p>
          )}
        </>
      )}
    </section>
  );
}

const FORM_ID = 'combo-form';

/** O combo como está gravado agora, se a recusa foi por ter mudado em outro lugar. */
function changedPromotion(reason: unknown): PromotionView | null {
  if (!(reason instanceof ApiError) || reason.code !== 'PROMOTION_CHANGED') return null;
  return (reason.details?.promotion as PromotionView | undefined) ?? null;
}

export function PromotionEditScreen() {
  const { id } = useParams();
  const promotionId = id === undefined ? null : Number(id);
  const navigate = useNavigate();
  /** O combo gravado; `null` no novo e enquanto carrega. */
  const [promotion, setPromotion] = useState<PromotionView | null>(null);
  /** Os campos como estavam ao abrir: o que difere disto falta salvar. */
  const [opened, setOpened] = useState<ComboForm>(emptyComboForm);
  const [form, setForm] = useState<ComboForm>(opened);
  /** Combo novo: o mesmo em toda tentativa de salvar. */
  const [clientId] = useState(() => newClientId());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** O último item que o botão acrescentou. */
  const [newGroup, setNewGroup] = useState<number | null>(null);
  const dirty = !sameComboForm(opened, form);
  const leaveSaved = useUnsavedWork(dirty);

  const load = useCallback(() => {
    if (promotionId === null) return;
    apiGet<{ promotion: PromotionView }>(`/api/promotions/${String(promotionId)}`)
      .then((response) => {
        const fields = comboFormFrom(response.promotion);
        setPromotion(response.promotion);
        setOpened(fields);
        setForm(fields);
        setError(null);
      })
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui abrir o combo.'));
      });
  }, [promotionId]);
  useEffect(() => {
    load();
  }, [load]);

  if (promotionId !== null && promotion === null) {
    return error === null ? (
      <p className="soft centered">Carregando…</p>
    ) : (
      <div className="page">
        <BackLink to="/combos" />
        <LoadError text={error} onRetry={load} />
      </div>
    );
  }

  const update = (next: ComboForm): void => {
    setForm(next);
    setError(null);
  };

  /** Grava; se o combo mudou em outro lugar, junta as duas mudanças e grava de novo. */
  const send = async (): Promise<void> => {
    let before = opened;
    let typed = form;
    let base = promotion;
    const taken: string[] = [];
    for (;;) {
      const built = buildCombo(typed);
      if (!built.ok) {
        setError(built.error);
        if (built.field !== null) goToNamedField(built.field);
        return;
      }
      try {
        const { promotion: saved } = await (base === null
          ? apiSend<{ promotion: PromotionView }>('POST', '/api/promotions', {
              ...built.body,
              clientId,
            })
          : apiSend<{ promotion: PromotionView }>('PUT', `/api/promotions/${String(base.id)}`, {
              ...built.body,
              openedAt: base.updatedAt,
            }));
        leaveSaved();
        void navigate('/combos', {
          replace: true,
          state: { notice: savedText(taken, `Combo ${saved.name} salvo.`) },
        });
        return;
      } catch (reason) {
        const current = changedPromotion(reason);
        if (current === null) throw reason;
        const merge = mergeComboForm(before, typed, current);
        base = current;
        before = comboFormFrom(current);
        typed = merge.form;
        taken.push(...merge.taken);
        setPromotion(current);
        setOpened(before);
        setForm(typed);
        if (merge.clashes.length > 0) {
          setError(clashText('este combo', merge.clashes));
          return;
        }
      }
    }
  };

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    send()
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui salvar o combo.'));
      })
      .finally(() => {
        setSaving(false);
      });
  };

  return (
    <div className="page">
      <div className="page-head sticky">
        <div>
          <BackLink to="/combos" />
          <h1>{promotion === null ? 'Novo combo' : promotion.name}</h1>
        </div>
        <button type="submit" form={FORM_ID} className="primary big" disabled={saving}>
          Salvar
        </button>
        <ErrorMessage text={error} />
      </div>
      <div className="cols">
        <form id={FORM_ID} className="card form" onSubmit={submit} onKeyDown={enterGoesOn}>
          <div className="fields">
            <label className="wide">
              Nome
              <input
                {...enterStops}
                data-field="name"
                value={form.name}
                maxLength={PROMOTION_NAME_MAX_LENGTH}
                autoFocus
                placeholder="ex.: Coca + salgadinho"
                onChange={(e) => {
                  update({ ...form, name: e.target.value });
                }}
              />
            </label>
            <label>
              Preço do combo (R$)
              <input
                inputMode="decimal"
                data-field="price"
                value={form.price}
                placeholder="ex.: 18,00"
                {...enterStops}
                {...selectOnFocus}
                onChange={(e) => {
                  update({ ...form, price: e.target.value });
                }}
              />
            </label>
            <label className="inline">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => {
                  update({ ...form, active: e.target.checked });
                }}
              />
              Está valendo
            </label>
          </div>
          {form.groups.map((group, index) => (
            <GroupEditor
              key={group.key}
              index={index}
              group={group}
              removable={form.groups.length > 1}
              firstEmpty={form.groups.find((item) => item.products.length === 0) === group}
              autoFocus={group.key === newGroup}
              onUnits={(units) => {
                update(setGroupUnits(form, group.key, units));
              }}
              onAdd={(product) => {
                update(addGroupProduct(form, group.key, product));
              }}
              onRemoveProduct={(productId) => {
                update(removeGroupProduct(form, group.key, productId));
              }}
              onRemove={() => {
                update(removeGroup(form, group.key));
              }}
            />
          ))}
          {form.groups.length < MAX_PROMOTION_GROUPS && (
            <div className="actions">
              <button
                type="button"
                onClick={() => {
                  const next = addGroup(form);
                  update(next);
                  setNewGroup(next.groups.at(-1)?.key ?? null);
                }}
              >
                Adicionar item
              </button>
            </div>
          )}
        </form>
        <PreviewPanel preview={comboPreview(form)} />
      </div>
    </div>
  );
}
