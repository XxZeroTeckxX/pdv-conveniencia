// A página do produto: o cadastro à esquerda, o estoque à direita e, embaixo, o que
// entrou e saiu e as mudanças de preço. Produto novo tem só o cadastro.
// O que mudou em outro computador com a página aberta não se perde ao salvar: a tela junta as
// duas mudanças.
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { CODE_MAX_LENGTH, formatDateTime, formatLocalDate } from '@pdv/domain';
import { ApiError, apiGet, apiSend, errorText } from '../api/client.ts';
import type { Category, CodeWarning, PriceChange, Product } from '../api/types.ts';
import { BackLink } from '../components/BackLink.tsx';
import { cursorMoved, cursorPlace, type CursorPlace } from '../components/cursor-place.ts';
import { Dialog } from '../components/Dialog.tsx';
import { enterGoesOn, enterStops } from '../components/enter-stops.ts';
import { ErrorMessage, LoadError, OkMessage } from '../components/Message.tsx';
import { useScanner } from '../components/scanner-context.ts';
import { goToField, goToNamedField, selectOnFocus } from '../components/select-on-focus.ts';
import { useUnsavedWork } from '../components/unsaved-work.ts';
import { useRefresh } from '../components/useRefresh.ts';
import { clashText, SAVED, savedText } from '../logic/form-merge.ts';
import { newClientId } from '../logic/pending-sale.ts';
import {
  addScannedCode,
  anotherCodeRow,
  buildProductInput,
  codeField,
  codeHint,
  describePriceChange,
  emptyForm,
  formFromProduct,
  inTypedOrder,
  mergeProductForm,
  packPriceHint,
  profitHint,
  sameProductForm,
  type CodeRow,
  type ProductForm,
} from '../logic/product-form.ts';
import { misreadText } from '../logic/sale-entry.ts';
import { dayAndTime } from '../logic/text.ts';
import { useSingleUser } from '../session/SessionContext.tsx';
import { StockHistory, StockPanel, useProductStock } from './product/StockPanel.tsx';

const FORM_ID = 'product-form';

function warningsFrom(error: ApiError): CodeWarning[] {
  const codes = error.details?.codes;
  return Array.isArray(codes) ? (codes as CodeWarning[]) : [];
}

const ENTRY = '/entrada';

/** Leitura que espera o servidor dizer de quem é o código. */
interface PendingRead {
  code: string;
  /** Onde estava o cursor na leitura. */
  from: CursorPlace;
}

/** A linha de código que a tela mostra à pessoa, e o campo em que o cursor para. */
interface ShownRow {
  key: number;
  field: 'code' | 'units' | null;
  /** Muda a cada vez que ela é mostrada. */
  turn: number;
}

/** O que a leitura fez no cadastro; antes, nada na tela dizia. */
interface Notice {
  text: string;
  ok: boolean;
}

/** O produto como está gravado agora, se a recusa foi por ter mudado em outro lugar. */
function changedProduct(reason: unknown): Product | null {
  if (!(reason instanceof ApiError) || reason.code !== 'PRODUCT_CHANGED') return null;
  return (reason.details?.product as Product | undefined) ?? null;
}

function ConfirmWarnings({
  warnings,
  busy,
  onConfirm,
  onClose,
}: {
  warnings: CodeWarning[];
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title="Confira o código de barras"
      backLabel="Voltar e corrigir"
      busy={busy}
      actions={
        <button type="button" className="primary" disabled={busy} onClick={onConfirm}>
          Salvar assim mesmo
        </button>
      }
      onClose={onClose}
    >
      {warnings.map((item) => (
        <p key={item.code}>
          <strong>{item.code}</strong>: {item.warning}
        </p>
      ))}
      <p>Se está igual ao da embalagem, pode salvar.</p>
    </Dialog>
  );
}

/** Um código; com mais de uma unidade (fardo), também o nome e o preço da embalagem. */
function CodeRowFields({
  form,
  row,
  shown,
  onChange,
  onRemove,
}: {
  form: ProductForm;
  row: CodeRow;
  /** "Adicionar código" e a leitura trazem a pessoa a esta linha. */
  shown: ShownRow | null;
  onChange: (row: CodeRow) => void;
  onRemove: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const unitsRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (shown === null) return;
    if (shown.field === null) rowRef.current?.scrollIntoView({ block: 'nearest' });
    else goToField(shown.field === 'code' ? codeRef.current : unitsRef.current);
  }, [shown]);
  const hint = codeHint(row.code);
  // O nome e o preço já digitados continuam à vista enquanto a pessoa troca as unidades.
  const isPack = row.units.trim() !== '1' || row.label !== '' || row.ownPrice !== '';
  return (
    <div className="code-row" ref={rowRef}>
      <label>
        Código
        <input
          ref={codeRef}
          aria-label="Código"
          data-field={codeField(row, 'code')}
          value={row.code}
          maxLength={CODE_MAX_LENGTH + 4}
          onChange={(e) => {
            onChange({ ...row, code: e.target.value });
          }}
        />
      </label>
      <label>
        Unidades
        <input
          ref={unitsRef}
          aria-label="Unidades"
          data-field={codeField(row, 'units')}
          inputMode="numeric"
          value={row.units}
          {...selectOnFocus}
          {...(row.code.trim() === '' ? {} : enterStops)}
          onChange={(e) => {
            onChange({ ...row, units: e.target.value });
          }}
        />
      </label>
      {hint.error !== null && <p className="form-error wide">{hint.error}</p>}
      {hint.warning !== null && <p className="field-warning wide">{hint.warning}</p>}
      {isPack && (
        <>
          <label>
            Nome da embalagem
            <input
              value={row.label}
              maxLength={30}
              placeholder="ex.: Fardo 12"
              onChange={(e) => {
                onChange({ ...row, label: e.target.value });
              }}
            />
          </label>
          <label className="wide-end">
            Preço da embalagem
            <input
              data-field={codeField(row, 'ownPrice')}
              inputMode="decimal"
              value={row.ownPrice}
              {...selectOnFocus}
              onChange={(e) => {
                onChange({ ...row, ownPrice: e.target.value });
              }}
            />
          </label>
          <p className="field-hint wide">{packPriceHint(form, row)}</p>
        </>
      )}
      {/* Depois dos campos: o Tab das Unidades caía aqui, e o espaço de "Fardo 12" tirava o
          código sem aviso. */}
      <button type="button" aria-label={`Tirar o código ${row.code}`} onClick={onRemove}>
        Tirar
      </button>
    </div>
  );
}

function PriceHistory({ product, history }: { product: Product; history: PriceChange[] }) {
  const singleUser = useSingleUser();
  return (
    <details className="card">
      <summary>Mudanças de preço e custo</summary>
      {history.length === 0 ? (
        <p className="soft">Nenhuma mudança ainda.</p>
      ) : (
        <table className="table compact">
          <thead>
            <tr>
              <th>Quando</th>
              <th>O que mudou</th>
              <th className="money">De</th>
              <th className="money">Para</th>
              {!singleUser && <th>Quem</th>}
            </tr>
          </thead>
          <tbody>
            {history.map((change) => {
              const text = describePriceChange(change);
              return (
                <tr key={change.id}>
                  <td className="nowrap">{dayAndTime(change.at)}</td>
                  <td>{text.what}</td>
                  <td className="money">{text.from}</td>
                  <td className="money">{text.to}</td>
                  {!singleUser && <td className="who">{change.actor}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="soft">
        Cadastrado em {formatLocalDate(product.createdAt)}. Última mudança no cadastro:{' '}
        {formatDateTime(product.updatedAt)}.
      </p>
    </details>
  );
}

export function ProductEditScreen() {
  const params = useParams();
  const [searchParams] = useSearchParams();
  /** Quem saiu da entrada para cadastrar volta para ela. */
  const back = searchParams.get('volta') === 'entrada' ? ENTRY : '/produtos';
  const navigate = useNavigate();
  const productId = params.id === undefined ? null : Number(params.id);

  const [product, setProduct] = useState<Product | null>(null);
  /** Os campos como estavam ao abrir ou ao salvar: o que difere disto falta salvar. */
  const [opened, setOpened] = useState<ProductForm>(() =>
    emptyForm(searchParams.get('codigo') ?? ''),
  );
  const [form, setForm] = useState(opened);
  /** Produto novo: o mesmo em toda tentativa de salvar. */
  const [clientId] = useState(() => newClientId());
  const [categories, setCategories] = useState<Category[]>([]);
  const [history, setHistory] = useState<PriceChange[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<CodeWarning[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Cada pedido para carregar: ao abrir, em "Tentar de novo", depois de salvar, a cada minuto. */
  const [request, setRequest] = useState({ background: false });
  const [shownRow, setShownRow] = useState<ShownRow | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reads, setReads] = useState<readonly PendingRead[]>([]);
  const saveRef = useRef<HTMLButtonElement>(null);
  const stockData = useProductStock(productId);
  const dirty = !sameProductForm(opened, form);
  const leaveSaved = useUnsavedWork(dirty);

  useEffect(() => {
    apiGet<{ categories: Category[] }>('/api/categories')
      .then((response) => {
        setCategories(response.categories);
      })
      .catch(() => undefined);
  }, []);

  /** O produto como está gravado, nos campos. */
  const show = (current: Product): void => {
    const fields = formFromProduct(current);
    setProduct(current);
    setOpened(fields);
    setForm(fields);
  };

  const loaded = useEffectEvent((current: Product) => {
    setLoadError(null);
    // Atualizar sozinha não mexe no que a pessoa está digitando; isso se junta ao salvar.
    if (product !== null && (dirty || saving || product.updatedAt === current.updatedAt)) return;
    show(current);
  });

  useEffect(() => {
    if (productId === null) return undefined;
    let cancelled = false;
    const { background } = request;
    const url = `/api/products/${String(productId)}`;
    apiGet<{ product: Product }>(url, { background })
      .then((response) => {
        if (!cancelled) loaded(response.product);
      })
      .catch((reason: unknown) => {
        if (!cancelled && !background) {
          setLoadError(errorText(reason, 'Não consegui abrir o produto.'));
        }
      });
    apiGet<{ history: PriceChange[] }>(`${url}/price-history`, { background })
      .then((response) => {
        if (!cancelled) setHistory(response.history);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [productId, request]);

  useRefresh(() => {
    setRequest({ background: true });
    stockData.refresh();
  });

  /** Mudou algo na tela: o "Salvo." e o erro de antes já não valem. */
  const change = (next: (current: ProductForm) => ProductForm): void => {
    setForm(next);
    setSavedMessage(null);
    setNotice(null);
    setError(null);
  };

  const update = (changes: Partial<ProductForm>): void => {
    change((current) => ({ ...current, ...changes }));
  };

  const showRow = (row: CodeRow, field: ShownRow['field']): void => {
    setShownRow((last) => ({ key: row.key, field, turn: (last?.turn ?? 0) + 1 }));
  };

  /**
   * O código lido entra na lista e aparece: antes, a linha nova ficava embaixo da tela, com
   * "1" nas unidades, e o fardo, ou o próximo produto, era salvo neste sem ninguém ver
   *. O de outro produto abre a página dele, como na lista de Produtos.
   */
  const settle = useEffectEvent((read: PendingRead, owner: Product | null) => {
    setReads((waiting) => waiting.slice(1));
    if (owner !== null && owner.id !== productId) {
      if (dirty || saving) {
        const text = `${read.code} é de ${owner.name}. Salve este produto antes de abrir o outro.`;
        setNotice({ text, ok: false });
      } else void navigate(`/produtos/${String(owner.id)}`, { replace: true });
      return;
    }
    const added = addScannedCode(form, read.code);
    if (added.already) {
      setNotice({ text: `O código ${added.row.code} já está neste produto.`, ok: true });
      return;
    }
    change(() => added.form);
    const askUnits = added.row.units.trim() === '';
    if (productId === null && !askUnits) {
      setNotice({ text: `Código lido: ${read.code}.`, ok: true });
      return;
    }
    const what = askUnits ? 'Digite quantas unidades ele tem; se' : 'Se';
    const text = `Código novo neste produto: ${read.code}. ${what} é de outro produto, use Tirar.`;
    setNotice({ text, ok: false });
    if (!cursorMoved(read.from)) showRow(added.row, askUnits ? 'units' : null);
  });

  const nextRead = reads[0];
  useEffect(() => {
    if (nextRead === undefined) return undefined;
    let cancelled = false;
    apiGet<{ product: Product }>(`/api/products/by-code/${encodeURIComponent(nextRead.code)}`)
      .then(({ product: owner }) => owner)
      // Sem cadastro, ou sem resposta: entra na lista, e o servidor confere ao salvar.
      .catch(() => null)
      .then((owner) => {
        if (!cancelled) settle(nextRead, owner);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [nextRead]);

  useScanner(({ code }) => {
    const misread = misreadText(code);
    if (misread !== null) setNotice({ text: misread, ok: false });
    else setReads((waiting) => [...waiting, { code, from: cursorPlace() }]);
  });

  const updateRow = (key: number, row: CodeRow | null): void => {
    change((current) => ({
      ...current,
      codes:
        row === null
          ? current.codes.filter((item) => item.key !== key)
          : current.codes.map((item) => (item.key === key ? row : item)),
    }));
  };

  /** Uma linha para o código novo, com o cursor nela; se já há uma vazia, é ela. */
  const addRow = (): void => {
    const empty = form.codes.find((row) => row.code.trim() === '');
    const row = empty ?? anotherCodeRow(form.codes);
    if (empty === undefined) update({ codes: [...form.codes, row] });
    showRow(row, 'code');
  };

  const suggestCode = (): void => {
    apiGet<{ code: string }>(`/api/products/suggest-code?name=${encodeURIComponent(form.name)}`)
      .then(({ code }) => {
        change((current) => addScannedCode(current, code, '1').form);
      })
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui criar um código.'));
      });
  };

  /** Grava; se o produto mudou em outro lugar, junta as duas mudanças e grava de novo. */
  const send = async (confirmedCodes: string[] | undefined): Promise<void> => {
    let before = opened;
    let typed = form;
    let base = product;
    const taken: string[] = [];
    for (;;) {
      const built = buildProductInput(typed);
      if (!built.ok) {
        setError(built.error);
        goToNamedField(built.field);
        return;
      }
      const body = confirmedCodes === undefined ? built.input : { ...built.input, confirmedCodes };
      try {
        const { product: saved } = await (base === null
          ? apiSend<{ product: Product }>('POST', '/api/products', { ...body, clientId })
          : apiSend<{ product: Product }>('PUT', `/api/products/${String(base.id)}`, {
              ...body,
              openedAt: base.updatedAt,
            }));
        setWarnings(null);
        if (base === null) {
          // Volta para a lista, pronta para o próximo código, ou para a entrada, com o produto.
          leaveSaved();
          // O código lido lá entra sozinho; o cadastrado pelo nome vai pelo endereço.
          const read = saved.codes.some(({ code }) => code === searchParams.get('codigo'));
          const entry = read ? ENTRY : `${ENTRY}?produto=${String(saved.id)}`;
          void navigate(back === ENTRY ? entry : back, {
            replace: true,
            state: { notice: `${saved.name} cadastrado.` },
          });
          return;
        }
        const sent = typed;
        const fields = inTypedOrder(formFromProduct(saved), sent);
        setProduct(saved);
        setOpened(fields);
        // O que foi digitado enquanto gravava continua na tela, por salvar.
        setForm((now) => (now === sent ? fields : mergeProductForm(sent, now, saved).form));
        setSavedMessage(savedText(taken));
        setRequest({ background: true }); // o histórico de preço
        stockData.reload(); // o aviso de acabando e o de validade podem ter mudado
        return;
      } catch (reason) {
        const current = changedProduct(reason);
        if (current === null) throw reason;
        const merge = mergeProductForm(before, typed, current);
        base = current;
        before = formFromProduct(current);
        typed = merge.form;
        taken.push(...merge.taken);
        setProduct(current);
        setOpened(before);
        setForm(typed);
        if (merge.clashes.length > 0) {
          setError(clashText('este produto', merge.clashes));
          return;
        }
      }
    }
  };

  const save = (confirmedCodes?: string[]): void => {
    setSaving(true);
    setSavedMessage(null);
    setNotice(null);
    setError(null);
    send(confirmedCodes)
      .catch((reason: unknown) => {
        if (reason instanceof ApiError && reason.code === 'CODE_NEEDS_CONFIRMATION') {
          setWarnings(warningsFrom(reason));
        } else {
          setWarnings(null);
          setError(errorText(reason, 'Não consegui salvar.'));
        }
      })
      .finally(() => {
        setSaving(false);
      });
  };

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    save();
  };

  /** Enter num campo não salva: vai ao próximo que falta e, com tudo preenchido, ao Salvar. */
  const onEnter = (event: KeyboardEvent<HTMLFormElement>): void => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
    if (enterGoesOn(event)) return;
    event.preventDefault();
    if (event.target.type !== 'checkbox') saveRef.current?.focus();
  };

  if (loadError !== null) {
    return (
      <div className="page">
        <BackLink to={back} />
        <LoadError
          text={loadError}
          onRetry={() => {
            setRequest({ background: false });
          }}
        />
      </div>
    );
  }
  if (productId !== null && product === null) return <p className="soft centered">Carregando…</p>;

  const profit = profitHint(form);
  const selectable = categories.filter(
    (category) => category.active || String(category.id) === form.categoryId,
  );

  const fields = (
    <form id={FORM_ID} className="card" onSubmit={submit} onKeyDown={onEnter}>
      <div className="fields">
        <label className="wide">
          Nome
          <input
            {...enterStops}
            data-field="name"
            value={form.name}
            maxLength={80}
            autoFocus={productId === null}
            onChange={(e) => {
              update({ name: e.target.value });
            }}
          />
        </label>
        <label>
          Preço de venda (R$)
          <input
            inputMode="decimal"
            data-field="price"
            value={form.price}
            placeholder="ex.: 6,50"
            {...enterStops}
            {...selectOnFocus}
            onChange={(e) => {
              update({ price: e.target.value });
            }}
          />
        </label>
        <label>
          Custo (R$)
          <input
            inputMode="decimal"
            data-field="cost"
            value={form.cost}
            placeholder="ex.: 2,08"
            {...enterStops}
            {...selectOnFocus}
            onChange={(e) => {
              update({ cost: e.target.value });
            }}
          />
        </label>
        {profit !== null && (
          <p className={profit.loss ? 'wide form-error' : 'wide soft'}>{profit.text}</p>
        )}
        <label>
          Categoria
          <select
            value={form.categoryId}
            onChange={(e) => {
              update({ categoryId: e.target.value });
            }}
          >
            <option value="">Sem categoria</option>
            {selectable.map((category) => (
              <option key={category.id} value={String(category.id)}>
                {category.name}
                {category.active ? '' : ' (fora de uso)'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Avisar quando restar menos de
          <input
            inputMode="numeric"
            data-field="minStock"
            value={form.minStock}
            placeholder="não avisar"
            {...selectOnFocus}
            onChange={(e) => {
              update({ minStock: e.target.value });
            }}
          />
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={form.tracksExpiry}
            onChange={(e) => {
              update({ tracksExpiry: e.target.checked });
            }}
          />
          Tem validade
        </label>
        {productId !== null && (
          <label className="inline">
            <input
              type="checkbox"
              checked={!form.active}
              onChange={(e) => {
                update({ active: !e.target.checked });
              }}
            />
            Fora de linha
          </label>
        )}
        {form.tracksExpiry && (
          <label className="wide">
            Avisar quantos dias antes de vencer
            <input
              inputMode="numeric"
              data-field="expiryAlertDays"
              value={form.expiryAlertDays}
              placeholder="vazio: o prazo que está em Ajustes"
              {...selectOnFocus}
              onChange={(e) => {
                update({ expiryAlertDays: e.target.value });
              }}
            />
          </label>
        )}
      </div>
      <h2>Códigos</h2>
      <p className="soft">Passe o leitor. No código do fardo, diga quantas unidades ele tem.</p>
      {form.codes.map((row) => (
        <CodeRowFields
          key={row.key}
          form={form}
          row={row}
          shown={row.key === shownRow?.key ? shownRow : null}
          onChange={(changed) => {
            updateRow(row.key, changed);
          }}
          onRemove={() => {
            updateRow(row.key, null);
          }}
        />
      ))}
      <div className="actions">
        <button type="button" onClick={addRow}>
          Adicionar código
        </button>
        <button
          type="button"
          title="Para produto sem código de barras: um código curto, como PAO"
          onClick={suggestCode}
          disabled={form.name.trim() === ''}
        >
          Criar código curto
        </button>
      </div>
      {form.codes.every((row) => row.code.trim() === '') && (
        <p className="soft">
          Não tem código de barras, como o pão? O código curto (PAO) se digita na venda. Sem ele,
          ache o produto pelo nome, com F2.
        </p>
      )}
    </form>
  );

  return (
    <div className="page">
      <div className="page-head sticky">
        <div>
          <BackLink to={back} />
          <h1>{product === null ? 'Novo produto' : product.name}</h1>
        </div>
        <div className="actions">
          {savedMessage === SAVED && <OkMessage text={SAVED} />}
          <button
            ref={saveRef}
            type="submit"
            form={FORM_ID}
            className="primary big"
            disabled={saving}
          >
            Salvar
          </button>
        </div>
        {/* Comprida, em linha própria: ao lado do botão, ele mudava de lugar. */}
        {savedMessage !== SAVED && <OkMessage text={savedMessage} />}
        <ErrorMessage text={error} />
        {notice !== null && (
          <p className={notice.ok ? 'form-ok' : 'field-warning'} role="status">
            {notice.text}
          </p>
        )}
      </div>
      {product === null ? (
        fields
      ) : (
        <>
          <div className="cols">
            {fields}
            <StockPanel product={product} data={stockData} />
          </div>
          <StockHistory data={stockData} />
          <PriceHistory product={product} history={history} />
        </>
      )}
      {warnings !== null && (
        <ConfirmWarnings
          warnings={warnings}
          busy={saving}
          onClose={() => {
            setWarnings(null);
          }}
          onConfirm={() => {
            save(warnings.map((item) => item.code));
          }}
        />
      )}
    </div>
  );
}
