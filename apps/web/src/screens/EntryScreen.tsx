// Receber mercadoria: passe o leitor em cada produto (o código do fardo já
// traz o tamanho) e digite quantos chegaram, o custo e a validade. Cada linha vira um lote; o
// custo do produto passa a ser o desta entrada. A leitura vale com o cursor em qualquer campo
//: o caminho natural é ler, digitar quantidade, custo e validade, e ler o próximo. Só
// com o teclado, o Enter leva de campo em campo e volta para o leitor.
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  checkCode,
  formatBRL,
  formatDate,
  formatQuantity,
  formatUnitCostNumber,
  MILLI_PER_UNIT,
  parseDate,
  STOCK_NOTE_MAX_LENGTH,
  storeDate,
} from '@pdv/domain';
import { ApiError, apiGet, apiSend, errorText } from '../api/client.ts';
import type { Entry, Product, ProductCode, ProductPage } from '../api/types.ts';
import { cursorMoved, cursorPlace, type CursorPlace } from '../components/cursor-place.ts';
import { DateInput } from '../components/DateInput.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { enterStops } from '../components/enter-stops.ts';
import { ErrorMessage, OkMessage } from '../components/Message.tsx';
import { useScanner } from '../components/scanner-context.ts';
import { goToField, goToNamedField, selectOnFocus } from '../components/select-on-focus.ts';
import { useMounted } from '../components/useMounted.ts';
import { useNotice } from '../components/useNotice.ts';
import {
  addMissed,
  emptyDraft,
  loadDraft,
  nextDraft,
  readsOf,
  saveDraft,
  type EntryDraft,
  type MissedRead,
} from '../logic/entry-draft.ts';
import {
  addScanned,
  buildEntry,
  costField,
  costWarning,
  entryTotal,
  extraLine,
  lineProblem,
  lineQtyMilli,
  lineUnitCost,
  refreshLine,
  setPackCost,
  setPacks,
  setTotal,
  splitLine,
  type EntryField,
  type EntryLineForm,
  type LineProblem,
  type ScannedCode,
} from '../logic/entry-form.ts';
import { newClientId } from '../logic/pending-sale.ts';
import { misreadText, QUANTITY_HINT, scannedText, splitQuantity } from '../logic/sale-entry.ts';
import { count, dayAndTime } from '../logic/text.ts';
import { newExpiryProblem } from '../logic/typed-date.ts';
import { typedWhole } from '../logic/typed-number.ts';

/** O campo da linha que cada recusa do servidor aponta; as outras, a quantidade. */
function fieldOfError(code: string, line: EntryLineForm): EntryField {
  if (code === 'ENTRY_COST_INVALID') return costField(line);
  const expiry = ['ENTRY_EXPIRY_REQUIRED', 'ENTRY_EXPIRY_INVALID', 'ENTRY_EXPIRY_PAST'];
  return expiry.includes(code) ? 'expiry' : 'packs';
}

/** Cadastrar no meio da entrada volta para ela, e não para a lista de Produtos. */
const registerLink = (code: string | null): string =>
  `/produtos/novo?${code === null ? '' : `codigo=${encodeURIComponent(code)}&`}volta=entrada`;

const outOfLineText = (name: string): string =>
  `${name} está fora de linha: desmarque "Fora de linha" na tela Produtos antes de receber. ` +
  'Esta entrada fica guardada.';

/** "Fardo 12 · 24 unidades · 2,80 a unidade"; solta, só o nome da embalagem. */
function lineDetail(line: EntryLineForm): string {
  if (line.packFactorMilli === MILLI_PER_UNIT) return line.packLabel;
  const qty = lineQtyMilli(line);
  const cost = lineUnitCost(line);
  return [
    line.packLabel,
    ...(qty === null ? [] : [`${formatQuantity(qty)} unidades`]),
    ...(cost === null ? [] : [`${formatUnitCostNumber(cost)} a unidade`]),
  ].join(' · ');
}

function fieldOf(key: number, field: EntryField): HTMLInputElement | null {
  return document.querySelector(`[data-line="${String(key)}"] [data-field="${field}"]`);
}

function LineRow({
  line,
  problem,
  last,
  sending,
  onChange,
  onRemove,
  onOtherExpiry,
  onDone,
}: {
  line: EntryLineForm;
  problem: LineProblem | null;
  /** A última mexida pelo leitor. */
  last: boolean;
  /** A entrada está indo para o servidor: o que se mudasse aqui não iria com ela. */
  sending: boolean;
  /** Muda a linha como ela está agora: uma leitura pode ter somado um há pouco. */
  onChange: (change: (line: EntryLineForm) => EntryLineForm) => void;
  onRemove: () => void;
  onOtherExpiry: () => void;
  /** Enter no último campo: volta para o leitor. */
  onDone: () => void;
}) {
  // Enter vai para o próximo campo; o Total, já calculado, não precisa de parada.
  const onKeyDown = (event: KeyboardEvent<HTMLTableRowElement>): void => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    const inputs = [...event.currentTarget.querySelectorAll('input')];
    const rest = inputs.slice(inputs.indexOf(event.target) + 1);
    const next = rest.find((input) => input.dataset.field !== 'total' || input.value === '');
    if (next === undefined) onDone();
    else goToField(next);
  };
  const invalid = (field: EntryField) => (problem?.field === field ? true : undefined);
  const warning = problem === null ? costWarning(line) : null;
  return (
    <tr className={last ? 'selected' : ''} data-line={line.key} onKeyDown={onKeyDown}>
      <td>
        <strong>{line.productName}</strong>
        <small>{lineDetail(line)}</small>
        {problem !== null && <small className="negative">{problem.text}</small>}
        {warning !== null && <small className="field-warning">{warning}</small>}
      </td>
      <td>
        <input
          {...selectOnFocus}
          aria-label="Quantidade"
          aria-invalid={invalid('packs')}
          data-field="packs"
          inputMode="numeric"
          readOnly={sending}
          value={line.packs}
          onChange={(e) => {
            const { value } = e.target;
            onChange((now) => setPacks(now, value));
          }}
        />
      </td>
      <td>
        <input
          {...selectOnFocus}
          aria-label="Custo de cada"
          aria-invalid={invalid('cost')}
          data-field="cost"
          inputMode="decimal"
          readOnly={sending}
          value={line.packCost}
          onChange={(e) => {
            const { value } = e.target;
            onChange((now) => setPackCost(now, value));
          }}
        />
      </td>
      <td>
        <input
          {...selectOnFocus}
          aria-label="Total"
          aria-invalid={invalid('total')}
          data-field="total"
          inputMode="decimal"
          readOnly={sending}
          value={line.total}
          onChange={(e) => {
            const { value } = e.target;
            onChange((now) => setTotal(now, value));
          }}
        />
      </td>
      <td>
        {line.tracksExpiry ? (
          <>
            <DateInput
              {...selectOnFocus}
              aria-label="Validade"
              aria-invalid={invalid('expiry')}
              data-field="expiry"
              readOnly={sending}
              value={line.expiry}
              onChange={(expiry) => {
                onChange((now) => ({ ...now, expiry }));
              }}
            />
            <button
              type="button"
              className="link"
              title="Parte chegou com outra validade"
              disabled={sending}
              onClick={onOtherExpiry}
            >
              Outra validade
            </button>
          </>
        ) : (
          <span className="soft">Sem validade</span>
        )}
      </td>
      <td>
        <button
          type="button"
          className="link"
          aria-label={`Tirar ${line.productName}`}
          disabled={sending}
          onClick={onRemove}
        >
          Tirar
        </button>
      </td>
    </tr>
  );
}

/** Separa parte da linha para outra validade, repartindo a quantidade e o custo. */
function SplitDialog({
  line,
  onSplit,
  onClose,
}: {
  line: EntryLineForm;
  onSplit: (packs: number, expiry: string) => void;
  onClose: () => void;
}) {
  const [packs, setPacksText] = useState('');
  const [expiry, setExpiry] = useState('');
  const [error, setError] = useState<string | null>(null);
  const all = typedWhole(line.packs) ?? 0;

  const submit = (): void => {
    const typed = typedWhole(packs);
    if (typed === null || typed < 1 || typed >= all) {
      setError(`Digite de 1 a ${String(all - 1)}: os outros ficam com a validade da linha.`);
      goToNamedField('split-packs');
      return;
    }
    const today = storeDate(new Date());
    const problem = newExpiryProblem(expiry, 'Digite a validade deles (dd/mm/aaaa).', today);
    if (problem === null) onSplit(typed, formatDate(parseDate(expiry) ?? today));
    else {
      setError(problem);
      goToNamedField('split-expiry');
    }
  };

  return (
    <Dialog
      title="Outra validade"
      error={error}
      actions={
        <button type="submit" className="primary">
          Separar
        </button>
      }
      onClose={onClose}
      onSubmit={submit}
    >
      <p>
        Dos {all} de <strong>{line.productName}</strong>, quantos têm outra validade?
      </p>
      <label>
        Quantos
        <input
          {...enterStops}
          data-field="split-packs"
          autoFocus
          inputMode="numeric"
          value={packs}
          onChange={(e) => {
            setPacksText(e.target.value);
            setError(null);
          }}
        />
      </label>
      <label>
        Validade deles
        <DateInput
          {...enterStops}
          data-field="split-expiry"
          value={expiry}
          onChange={(text) => {
            setExpiry(text);
            setError(null);
          }}
        />
      </label>
    </Dialog>
  );
}

/** Os códigos lidos que não entraram, com o motivo de cada um. */
function MissedCard({
  items,
  sending,
  onRetry,
  onDrop,
}: {
  items: readonly MissedRead[];
  sending: boolean;
  onRetry: (item: MissedRead) => void;
  onDrop: (code: string) => void;
}) {
  // O aviso novo aparece mesmo com a tela lá embaixo, na última linha da nota.
  const lastRef = useRef<HTMLDivElement>(null);
  const last = items.at(-1);
  useEffect(() => {
    lastRef.current?.scrollIntoView({ block: 'nearest' });
  }, [last]);
  return (
    <section className="card stack" aria-label="Não entraram">
      <h2>{items.length === 1 ? 'Não entrou' : 'Não entraram'}</h2>
      {items.map((item) => (
        <div key={item.code} className="missed" ref={item === last ? lastRef : null}>
          <p className="field-warning" role="alert">
            {item.text}
            {readsOf(item) > 1 && ` Lido ${String(readsOf(item))} vezes.`}
          </p>
          <div className="actions">
            {item.register !== undefined && <Link to={item.register}>Cadastrar produto</Link>}
            <button
              type="button"
              className="link"
              disabled={sending}
              onClick={() => {
                onRetry(item);
              }}
            >
              Procurar de novo
            </button>
            <button
              type="button"
              className="link"
              aria-label={`Tirar ${item.code}`}
              onClick={() => {
                onDrop(item.code);
              }}
            >
              Tirar
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

type Message = Omit<MissedRead, 'code' | 'reads'>;

/** O que procurar: o código ou o nome, e quantos. */
interface Lookup {
  text: string;
  packs: number;
  /** Veio do leitor. */
  scanned: boolean;
  /** Procurado de novo: por quem clicou, ou sozinho, ao abrir a tela. */
  again?: 'asked' | 'opening';
}

/** Os produtos achados pelo nome. */
interface Choices {
  page: ProductPage;
  packs: number;
  /** O que o Enter escolhe; as setas mudam. */
  picked: number;
}

export function EntryScreen() {
  const navigate = useNavigate();
  const mounted = useMounted();
  const [saved] = useState<EntryDraft>(() => loadDraft(window.localStorage));
  /**
   * `lastKey`: a linha que o leitor acabou de criar ou somar. `resumed`: a entrada como veio
   * do computador, com o que entrou sozinho ao abrir; a tela diz de quando ela é.
   */
  const [{ draft, lastKey, resumed }, setEntry] = useState<{
    draft: EntryDraft;
    lastKey: number | null;
    resumed: EntryDraft;
  }>({ draft: saved, lastKey: null, resumed: saved });
  const { lines, missed, note } = draft;
  const notice = useNotice();
  const [params, setParams] = useSearchParams();
  const [scan, setScan] = useState('');
  const [choices, setChoices] = useState<Choices | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<LineProblem | null>(null);
  const [saving, setSaving] = useState(false);
  /** Leituras que ainda esperam o servidor: a entrada não vai sem elas. */
  const [looking, setLooking] = useState(0);
  /** `split`: a chave da linha que vai ser repartida. */
  const [dialog, setDialog] = useState<{ split: number } | 'erase' | 'missed' | 'costs' | null>(
    null,
  );
  /** Aonde o erro leva o cursor, depois de a linha ser desenhada: o campo pode ser novo. */
  const [target, setTarget] = useState<LineProblem | null>(null);
  useEffect(() => {
    if (target !== null) goToField(fieldOf(target.key, target.field));
  }, [target]);
  const scanRef = useRef<HTMLInputElement>(null);

  // Tudo o que muda fica guardado no computador na hora.
  useEffect(() => {
    if (draft !== saved) saveDraft(window.localStorage, draft, new Date());
  }, [draft, saved]);

  const change = (changed: (draft: EntryDraft) => Partial<EntryDraft>): void => {
    setEntry((current) => ({
      ...current,
      draft: { ...current.draft, ...changed(current.draft) },
    }));
  };
  const setLines = (changed: (lines: EntryLineForm[]) => EntryLineForm[]): void => {
    change((current) => ({ lines: changed(current.lines) }));
  };

  // Nota comprida: a linha lida aparece, mesmo embaixo da tela.
  const readings = lines.find((line) => line.key === lastKey)?.packs;
  useEffect(() => {
    if (lastKey === null) return;
    document
      .querySelector(`[data-line="${String(lastKey)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [lastKey, readings]);

  /** `from`: onde estava o cursor na leitura. */
  const add = (
    product: Product,
    code: ScannedCode | null,
    packs: number,
    from: CursorPlace,
    opening: boolean,
  ): void => {
    // O cursor volta para o leitor, menos se a pessoa já foi para outro campo ou já digita: com
    // o servidor lento, o fim do custo ia parar no campo do leitor.
    if (!cursorMoved(from)) scanRef.current?.focus();
    setEntry(({ draft: current, resumed: before }) => {
      const next = addScanned(current.lines, product, code, packs);
      const left = current.missed.filter((item) => item.code !== code?.code);
      const changed = { ...current, lines: next, missed: left };
      const key = next.at(-1)?.key ?? null;
      return { draft: changed, lastKey: key, resumed: opening ? changed : before };
    });
    setChoices(null);
    setMessage(null);
    setError(null);
    setProblem(null);
  };

  /** O código cadastrado entra; senão, busca pelo nome. */
  const find = async (lookup: Lookup, from: CursorPlace): Promise<void> => {
    const { text, packs, scanned, again } = lookup;
    setChoices(null);
    setMessage(null);
    setError(null);
    const typed = checkCode(text);
    // Lido no leitor, o que não entra fica anotado; quem digita está olhando para a tela.
    const noted = scanned || (typed.ok && typed.kind === 'barcode');
    const refuse = (message: Message): void => {
      if (noted) {
        // Ao abrir a tela, só muda o que tem algo novo a dizer.
        if (again === 'opening' && missed.some((item) => item.text === message.text)) return;
        const item = { code: typed.ok ? typed.code : text, reads: packs, ...message };
        change((current) => ({ missed: addMissed(current.missed, item, again !== undefined) }));
      } else setMessage(message);
    };
    const misread = scanned ? misreadText(text) : null;
    if (misread !== null) {
      refuse({ text: misread });
      return;
    }
    try {
      const { product, code } = await apiGet<{ product: Product; code: ProductCode }>(
        `/api/products/by-code/${encodeURIComponent(text)}`,
      );
      if (product.active) add(product, code, packs, from, again === 'opening');
      else refuse({ name: product.name, text: outOfLineText(product.name) });
      return;
    } catch (reason) {
      if (!(reason instanceof ApiError) || reason.status !== 404) {
        if (again === 'opening') return; // o aviso que já estava lá diz mais
        const why = errorText(reason, 'Não consegui procurar o código.');
        if (noted) refuse({ text: `${text}: ${why}` });
        else setError(why);
        return;
      }
    }
    const search = (status: 'active' | 'inactive'): Promise<ProductPage> => {
      const q = encodeURIComponent(text.slice(0, 100));
      return apiGet<ProductPage>(`/api/products?q=${q}&status=${status}&limit=10`);
    };
    try {
      const page = await search('active');
      if (page.products.length > 0) {
        setChoices({ page, packs, picked: 0 });
        return;
      }
      // Só fora de linha com esse nome: mandar cadastrar levaria a um segundo produto com o
      // mesmo nome; mas a palavra pode ser de um produto novo, então a mensagem dá as
      // duas saídas.
      const { products: inactive } = await search('inactive');
      const register = registerLink(typed.ok && typed.kind === 'barcode' ? typed.code : null);
      refuse({
        text:
          inactive.length === 0
            ? `Nenhum produto com "${text}". Cadastre-o e volte: esta entrada fica guardada.`
            : `${inactive.map((item) => item.name).join(', ')} ` +
              `${inactive.length === 1 ? 'está' : 'estão'} fora de linha: desmarque "Fora de ` +
              'linha" na tela Produtos antes de receber. Se for outro produto, cadastre-o.',
        register,
      });
    } catch (reason) {
      setError(errorText(reason, 'Não consegui buscar o produto.'));
    }
  };

  // Uma procura por vez, na ordem das leituras: com o servidor lento, nenhuma se perde.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const enqueue = (work: () => Promise<void>): void => {
    setLooking((waiting) => waiting + 1);
    queue.current = queue.current.then(work).finally(() => {
      setLooking((waiting) => waiting - 1);
    });
  };
  const lookUp = (lookup: Lookup): void => {
    const from = cursorPlace();
    // O campo já fica pronto para o próximo: antes, a leitura seguinte grudava nesta.
    if (from.element === scanRef.current) from.value = '';
    setScan('');
    enqueue(() => find(lookup, from));
  };
  useScanner(({ code, before }) => {
    // "3*" e o leitor, como em Vender: o "3*" sumia calado, e entrava 1.
    const { packs } = splitQuantity(scannedText([before, scan], code));
    setScan('');
    if (saving || packs === null) {
      const why = saving
        ? 'a entrada anterior estava sendo gravada. Procure de novo.'
        : `não entrou. ${QUANTITY_HINT}`;
      const item = { code, text: `${code}: ${why}`, reads: packs ?? 1 };
      change((current) => ({ missed: addMissed(current.missed, item) }));
    } else lookUp({ text: code, packs, scanned: true });
  });

  /** O produto escolhido pelo nome, ou o da página de onde a pessoa veio (`opening`). */
  const bring = (productId: number, packs: number, opening = false): void => {
    const from = cursorPlace();
    enqueue(async () => {
      try {
        const { product } = await apiGet<{ product: Product }>(
          `/api/products/${String(productId)}`,
        );
        if (product.active) add(product, null, packs, from, opening);
        else setMessage({ text: outOfLineText(product.name) });
      } catch (reason) {
        setError(errorText(reason, 'Não consegui abrir o produto.'));
      }
    });
  };

  // Quem saiu para cadastrar volta com o produto na entrada, e quem veio da página de um
  // produto o recebe aqui: antes, era preciso achá-lo de novo.
  const started = useRef(false);
  const start = useEffectEvent(() => {
    for (const item of saved.missed) {
      lookUp({ text: item.code, packs: readsOf(item), scanned: true, again: 'opening' });
    }
    const productId = Number(params.get('produto'));
    if (Number.isSafeInteger(productId) && productId > 0) bring(productId, 1, true);
    if (params.size > 0) setParams({}, { replace: true });
  });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    start();
  }, []);

  const choose = (productId: number, packs: number): void => {
    setChoices(null);
    scanRef.current?.focus();
    bring(productId, packs);
  };

  const onScanKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') {
      setScan('');
      setChoices(null);
      setMessage(null);
    }
    if (choices !== null && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const picked = choices.picked + (event.key === 'ArrowDown' ? 1 : -1);
      if (choices.page.products[picked] !== undefined) setChoices({ ...choices, picked });
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (saving || event.repeat) return;
    const { packs, rest, start: typedFrom } = splitQuantity(scan);
    const chosen = choices?.page.products[choices.picked];
    if (packs === null) setMessage({ text: QUANTITY_HINT });
    else if (rest !== '') lookUp({ text: rest, packs, scanned: false });
    else if (typedFrom > 0) setMessage({ text: `${String(packs)} de qual produto?` });
    else if (choices !== null && chosen !== undefined) choose(chosen.id, choices.packs);
    // Enter sem nada escrito: vai preencher a última linha.
    else goToField(fieldOf(lines.at(-1)?.key ?? 0, 'packs'));
  };

  /** Mostra o problema na linha e leva o cursor até ele. */
  const showProblem = (text: string, found: LineProblem | null): void => {
    setError(text);
    setProblem(found);
    setTarget(found);
  };

  /** `asked`: o que a pessoa já respondeu. */
  const save = (asked: { costs?: boolean; missed?: boolean } = {}): void => {
    const built = buildEntry(note, lines);
    if (!built.ok) {
      showProblem(built.error, built.problem);
      return;
    }
    if (asked.costs !== true && lines.some((line) => costWarning(line) !== null)) {
      setDialog('costs');
      return;
    }
    if (asked.missed !== true && missed.length > 0) {
      setDialog('missed');
      return;
    }
    setSaving(true);
    setError(null);
    setProblem(null);
    apiSend<{ entry: Entry }>('POST', '/api/stock/entries', {
      clientId: draft.clientId,
      ...built.body,
    })
      .then(({ entry }) => {
        // Só a entrada que foi gravada sai do computador (outra pode ter sido começada).
        const now = loadDraft(window.localStorage);
        if (now.clientId === draft.clientId) {
          saveDraft(window.localStorage, nextDraft(draft, now), new Date());
        }
        if (!mounted.current) return;
        void navigate(`/entradas/${String(entry.id)}`, {
          replace: true,
          state: { notice: 'Mercadoria no estoque.' },
        });
      })
      .catch((reason: unknown) => {
        const text = errorText(reason, 'Não consegui colocar no estoque.');
        const details = reason instanceof ApiError ? reason.details : null;
        const code = reason instanceof ApiError ? reason.code : '';
        const line = typeof details?.line === 'number' ? lines[details.line] : undefined;
        if (code === 'ENTRY_REQUEST_REUSED') {
          // A primeira já entrou: o que ficar aqui é outra entrada.
          change(() => ({ clientId: newClientId() }));
        }
        if (line === undefined) {
          setError(text);
          return;
        }
        // O cadastro mudou com a entrada aberta: a linha passa a ser a de agora.
        const fresh = refreshLine(line, details ?? {});
        setLines((current) => current.map((item) => (item.key === line.key ? fresh : item)));
        const field = fieldOfError(code, fresh);
        showProblem(text, { key: line.key, field, text: 'confira esta linha' });
      })
      .finally(() => {
        setSaving(false);
      });
  };

  const update = (key: number, edit: ((line: EntryLineForm) => EntryLineForm) | null): void => {
    const shown = lines.find((item) => item.key === key);
    const line = edit === null || shown === undefined ? null : edit(shown);
    setLines((current) =>
      edit === null
        ? current.filter((item) => item.key !== key)
        : current.map((item) => (item.key === key ? edit(item) : item)),
    );
    setError(null);
    setProblem((current) => {
      if (current?.key !== key || line === null) return current?.key === key ? null : current;
      // O aviso some quando a linha fica certa, não na primeira tecla.
      const now = lineProblem(line, storeDate(new Date()));
      return now?.field === current.field ? now : null;
    });
    if (line === null) scanRef.current?.focus();
  };

  /** Reparte a linha como ela está agora: uma leitura pode ter chegado com a janela aberta. */
  const replaceLine = (key: number, parts: (line: EntryLineForm) => EntryLineForm[]): void => {
    setEntry(({ draft: current }) => {
      const index = current.lines.findIndex((item) => item.key === key);
      const line = current.lines[index];
      if (line === undefined) return { draft: current, lastKey: null, resumed };
      const next = parts(line);
      return {
        draft: { ...current, lines: current.lines.toSpliced(index, 1, ...next) },
        lastKey: next.at(-1)?.key ?? null,
        resumed,
      };
    });
  };

  const otherExpiry = (line: EntryLineForm): void => {
    if ((typedWhole(line.packs) ?? 0) >= 2) setDialog({ split: line.key });
    else replaceLine(line.key, (now) => [now, extraLine(now)]);
  };

  const splitting =
    dialog !== null && typeof dialog === 'object'
      ? lines.find((line) => line.key === dialog.split)
      : undefined;
  const oddCosts = lines.filter((line) => costWarning(line) !== null);

  return (
    <div className="page">
      <div className="page-head">
        <h1>Receber mercadoria</h1>
        <div className="actions">
          {lines.length > 0 && (
            <button
              type="button"
              className="link"
              disabled={saving}
              onClick={() => {
                setDialog('erase');
              }}
            >
              Apagar tudo
            </button>
          )}
          <Link to="/entradas">Entradas anteriores</Link>
        </div>
      </div>
      <OkMessage text={notice} />
      {draft === resumed && saved.savedAt !== null && (
        <p className="soft">
          Continuando a entrada que ficou guardada em {dayAndTime(saved.savedAt)}.
        </p>
      )}
      <div className="entry-scan">
        <input
          ref={scanRef}
          className="scan-input"
          aria-label="Código ou nome do produto"
          value={scan}
          autoFocus
          readOnly={saving}
          maxLength={100}
          placeholder="Passe o produto ou o fardo no leitor, ou digite o nome"
          onChange={(e) => {
            setScan(e.target.value);
            setChoices(null);
            setMessage(null);
          }}
          onKeyDown={onScanKey}
        />
        {message !== null && (
          <p className="field-warning" role="alert">
            {message.text}{' '}
            {message.register !== undefined && <Link to={message.register}>Cadastrar produto</Link>}
          </p>
        )}
        {choices !== null && (
          <div className="card stack">
            <p>
              Escolha o produto (Enter, setas ou clique):
              {choices.page.total > choices.page.products.length && (
                <span className="soft">
                  {' '}
                  {choices.page.products.length} de {choices.page.total}. Digite mais do nome para
                  ver os outros.
                </span>
              )}
            </p>
            <div className="actions entry-choices">
              {choices.page.products.map((product, index) => (
                <button
                  key={product.id}
                  type="button"
                  className={index === choices.picked ? 'selected' : ''}
                  disabled={saving}
                  onClick={() => {
                    choose(product.id, choices.packs);
                  }}
                >
                  {product.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {missed.length > 0 && (
        <MissedCard
          items={missed}
          sending={saving}
          onRetry={(item) => {
            lookUp({ text: item.code, packs: readsOf(item), scanned: true, again: 'asked' });
          }}
          onDrop={(code) => {
            change((current) => ({ missed: current.missed.filter((item) => item.code !== code) }));
          }}
        />
      )}
      <section className="card flush">
        {lines.length === 0 ? (
          <p className="soft sale-empty">Passe o leitor no primeiro produto que chegou.</p>
        ) : (
          <table className="table entry-lines">
            <thead>
              <tr>
                <th>Produto</th>
                <th>Quantidade</th>
                <th>Custo de cada</th>
                <th>Total</th>
                <th>Validade</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <LineRow
                  key={line.key}
                  line={line}
                  last={line.key === lastKey}
                  sending={saving}
                  problem={problem?.key === line.key ? problem : null}
                  onChange={(edit) => {
                    update(line.key, edit);
                  }}
                  onRemove={() => {
                    update(line.key, null);
                  }}
                  onOtherExpiry={() => {
                    otherExpiry(line);
                  }}
                  onDone={() => {
                    scanRef.current?.focus();
                  }}
                />
              ))}
            </tbody>
          </table>
        )}
      </section>
      <ErrorMessage text={error} />
      <div className="entry-foot">
        <label>
          Fornecedor ou nota (opcional)
          <input
            value={note}
            readOnly={saving}
            maxLength={STOCK_NOTE_MAX_LENGTH}
            onChange={(e) => {
              const text = e.target.value;
              change(() => ({ note: text }));
            }}
          />
        </label>
        <p className="entry-total">
          {lines.length > 1 && `${count(lines.length, 'linha', 'linhas')} · `}
          Total <strong>{formatBRL(entryTotal(lines))}</strong>
        </p>
        <button
          type="button"
          className="primary big"
          disabled={saving || looking > 0 || lines.length === 0}
          onClick={() => {
            save();
          }}
        >
          Colocar no estoque
        </button>
      </div>
      <p className="soft">O custo de cada produto passa a ser o desta entrada.</p>
      {dialog === 'erase' && (
        <Dialog
          title="Apagar esta entrada?"
          actions={
            <button
              type="button"
              className="danger"
              onClick={() => {
                setDialog(null);
                setEntry({ draft: emptyDraft(), lastKey: null, resumed: saved });
                setMessage(null);
                setChoices(null);
                setError(null);
                setProblem(null);
                scanRef.current?.focus();
              }}
            >
              Apagar tudo
            </button>
          }
          onClose={() => {
            setDialog(null);
          }}
        >
          <p>
            {lines.length === 1 ? 'A linha digitada sai' : `As ${String(lines.length)} linhas saem`}{' '}
            da tela. Nada foi para o estoque ainda.
          </p>
        </Dialog>
      )}
      {dialog === 'costs' && (
        <Dialog
          title="O custo está certo?"
          actions={
            <button
              type="button"
              className="primary"
              onClick={() => {
                setDialog(null);
                save({ costs: true });
              }}
            >
              Está certo
            </button>
          }
          onClose={() => {
            const [line] = oddCosts;
            setDialog(null);
            if (line !== undefined) {
              setTarget({ key: line.key, field: costField(line), text: '' });
            }
          }}
        >
          {oddCosts.map((line) => (
            <p key={line.key}>
              <strong>{line.productName}</strong>: {costWarning(line)}
            </p>
          ))}
        </Dialog>
      )}
      {dialog === 'missed' && (
        <Dialog
          title="Colocar sem o que não entrou?"
          actions={
            <button
              type="button"
              className="primary"
              onClick={() => {
                setDialog(null);
                save({ costs: true, missed: true });
              }}
            >
              Colocar sem eles
            </button>
          }
          onClose={() => {
            setDialog(null);
          }}
        >
          <p>Estes foram lidos e ficam fora do estoque:</p>
          <ul>
            {missed.map((item) => (
              <li key={item.code}>
                {item.name === undefined ? item.code : `${item.name} (${item.code})`}
                {readsOf(item) > 1 && `, lido ${String(readsOf(item))} vezes`}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
      {splitting !== undefined && (
        <SplitDialog
          line={splitting}
          onClose={() => {
            setDialog(null);
          }}
          onSplit={(packs, expiry) => {
            replaceLine(splitting.key, (now) => splitLine(now, packs, expiry));
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}
