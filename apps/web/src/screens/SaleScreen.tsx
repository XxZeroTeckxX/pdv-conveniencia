// Tela de venda, toda pelo teclado:
// - o campo de leitura fica sempre ativo; o leitor manda o código e o Enter; "3*código"
//   vende 3; código sem cadastro abre o cadastro rápido, e um pedaço de nome, a busca;
// - a leitura do leitor vale com o cursor em qualquer lugar: com uma janela que não
//   pode fechar (gravando, cadastro rápido), ela espera e entra na venda em seguida;
// - setas escolhem a linha, Del tira, F2 busca pelo nome, F4 vai ao pagamento, Esc apaga o que
//   foi digitado e, com o campo vazio, limpa a venda (Ctrl+Z desfaz);
// - no pagamento, F6 a F9 escolhem a forma e Enter finaliza;
// - a venda tem um identificador só, do primeiro produto até sair da tela, e fica pendente no
//   app até o servidor confirmar (reenvio seguro); a pendente de outro dia de caixa não vai
//   sozinha, e o erro do servidor que se repete dá à pessoa a saída de guardar a venda para
//   conferir.
// O catálogo fica na memória; a conferência com o servidor (preço e estoque) corre em
// segundo plano depois de cada mudança, sem travar a leitura. Os combos saem na hora, do
// mesmo motor do servidor, e a venda vai com o total que a tela mostrou.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type SyntheticEvent,
} from 'react';
import { Link } from 'react-router';
import {
  addToCart,
  cartTotalCents,
  formatBRL,
  parseBRL,
  PAYMENT_METHOD_LABELS,
  removeLine,
  type CartLine,
  type PaymentInput,
  type PaymentMethod,
  type Promotion,
} from '@pdv/domain';
import { ApiError, apiGet, apiSend, errorText, SALE_TIMEOUT_MS } from '../api/client.ts';
import { Overlay } from '../components/Overlay.tsx';
import { useCashStatus } from '../components/cash-status.ts';
import { OpenCashLink } from '../components/OpenCashLink.tsx';
import { useMounted } from '../components/useMounted.ts';
import { useQuickSwitchOpen } from '../components/quick-switch-context.ts';
import { SaleMark } from '../components/SalesTable.tsx';
import { useScanner } from '../components/scanner-context.ts';
import type { CashStatus, FinalizeResult, Product, SaleCheck, SaleSummary } from '../api/types.ts';
import { CatalogIndex, type CatalogProduct, type CatalogResponse } from '../logic/catalog.ts';
import { isNumpadOff, isTypingTag, shouldReclaimFocus } from '../logic/focus.ts';
import { retryUntilLoaded } from '../logic/retry.ts';
import { SCAN_MAX_GAP_MS } from '../logic/scanner.ts';
import {
  pendingChangeCents,
  pendingNeedsQuestion,
  PENDING_SALE_KEY,
  SET_ASIDE_KEY,
  storagePendingStore,
  submitSale,
  type PendingMeta,
  type SaleLineRequest,
  type SaleRequest,
  type SetAsideSale,
} from '../logic/pending-sale.ts';
import {
  lineFromSearch,
  readEntry,
  scannedText,
  splitQuantity,
  type SaleEntry,
} from '../logic/sale-entry.ts';
import {
  addPriceNews,
  adoptPendingCart,
  applyPrices,
  canDismissReceipt,
  CART_KEY,
  cartClientId,
  cartPromotions,
  changedPrices,
  clearDialogAction,
  clearSoldCart,
  lineFromMatch,
  lineKey,
  loadCart,
  loadWaiting,
  NOT_A_VALUE,
  PAYMENT_KEYS,
  priceChangedNotice,
  priceNewsText,
  receiptWasRead,
  refreshLines,
  refusedLineProblem,
  restoreCart,
  saleDoneText,
  saveCart,
  saveWaiting,
  setPayment,
  stockLabels,
  stockProblem,
  toRequestLines,
  waitsForSale,
  withoutLineNumber,
  type CartAfterSale,
  type CartProblem,
  type PriceNews,
} from '../logic/sale-state.ts';
import { amount, count, timeOf } from '../logic/text.ts';
import { CartTable } from './sale/CartTable.tsx';
import { PaymentPanel } from './sale/PaymentPanel.tsx';
import {
  ConfirmingDialog,
  PendingAskDialog,
  StuckDialog,
  WaitingNote,
} from './sale/PendingDialogs.tsx';
import { QuickRegisterDialog } from './sale/QuickRegisterDialog.tsx';
import { Receipt } from './sale/Receipt.tsx';
import { SearchDialog } from './sale/SearchDialog.tsx';
import { SetAsideCard } from './sale/SetAsideCard.tsx';

/** De quanto em quanto tempo a tela busca o que mudou no cadastro e no caixa. */
const REFRESH_MS = 60_000;
const CHECK_DELAY_MS = 250;
const RETRY_DELAY_MS = 2000;
/** O que foi passado depois de a venda ser enviada não estava nela. */
const KEPT_TEXT = 'O que foi passado depois dela continua na tela.';
/**
 * Teclas que o Edge usa fora do app do caixa: a segunda F4 levava o cursor para a barra de
 * endereço, e o valor recebido era digitado lá. O F5 recarrega, e a venda fica.
 */
const BROWSER_KEYS = new Set(['F1', 'F3', 'F4', 'F6', 'F7', 'F8', 'F9', 'F10']);
/** Espera entre as tentativas da primeira carga do caixa e do catálogo. */
const FIRST_LOAD_RETRY_MS = 3000;

type Mode =
  | 'cart'
  | 'search'
  | 'register'
  | 'clear'
  | 'payment'
  | 'confirming'
  /** Pendente de outro dia de caixa (ou sem data, ou caixa fechado): pergunta. */
  | 'pending-ask'
  /** O servidor respondeu com erro várias vezes seguidas: a pessoa decide. */
  | 'stuck';
type Message = { kind: 'ok' | 'warning' | 'error'; text: string } | null;
const MESSAGE_CLASS = { ok: 'form-ok', warning: 'field-warning', error: 'form-error' } as const;

function toCatalogProduct(product: Product): CatalogProduct {
  return {
    id: product.id,
    name: product.name,
    active: product.active,
    priceCents: product.priceCents,
    codes: product.codes.map((code) => ({
      code: code.code,
      kind: code.kind,
      factorMilli: code.factorMilli,
      label: code.label,
      priceCents: code.priceCents,
      ownPrice: code.ownPriceCents !== null,
    })),
  };
}

/** As janelas da venda deixam a leitura chegar à tela, que decide pelo momento da venda. */
const passScan = (): false => false;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Sem resposta logo, reenvia sozinha; se a sessão caiu, espera o PIN: nada se perde. */
const SALE_REQUEST = { timeoutMs: SALE_TIMEOUT_MS, saves: false } as const;

/** O total sempre cabe no bloco amarelo, com valor grande também. */
function priceSize(text: string): string {
  if (text.length > 12) return 'price small';
  return text.length > 9 ? 'price medium' : 'price';
}

export function SaleScreen() {
  const catalog = useMemo(() => new CatalogIndex(), []);
  const store = useMemo(() => storagePendingStore(window.localStorage), []);
  const [catalogReady, setCatalogReady] = useState(false);
  // Os combos ativos da última carga do catálogo (cada carga traz a lista inteira).
  const [promotions, setPromotions] = useState<readonly Promotion[]>([]);
  const [cash, setCash] = useState<CashStatus | null>(null);
  // A primeira consulta do caixa falhou e está sendo tentada de novo.
  const [cashRetrying, setCashRetrying] = useState(false);
  const [recent, setRecent] = useState<SaleSummary[]>([]);
  // Venda pendente de antes (app fechado ou queda): vai antes de qualquer venda nova.
  const [initialPending] = useState(() => {
    const pending = store.load();
    if (pending !== null) adoptPendingCart(window.localStorage, pending.clientId);
    return pending;
  });
  const [initialMeta] = useState(() => store.meta());
  const [lines, setLines] = useState<CartLine[]>(() => loadCart(window.localStorage));
  /** O que "Limpar tudo" tirou, para desfazer. */
  const [cleared, setCleared] = useState<{ lines: CartLine[]; clientId: string } | null>(null);
  // De volta à venda, a última linha fica marcada, como depois de cada leitura.
  const [selected, setSelected] = useState(() => lines.length - 1);
  // A última conferência. O aviso de cada produto vale até a próxima chegar.
  const [check, setCheck] = useState<{ lines: CartLine[]; result: SaleCheck } | null>(null);
  /** Muda para conferir de novo os mesmos produtos. */
  const [checkRound, setCheckRound] = useState(0);
  const [problem, setProblem] = useState<CartProblem | null>(null);
  const [priceNews, setPriceNews] = useState<PriceNews[]>([]);
  const [setAside, setSetAside] = useState<SetAsideSale[]>(() => store.setAsideList());
  const [sendingAside, setSendingAside] = useState(false);
  const [stuckError, setStuckError] = useState<ApiError | null>(null);
  const [mode, setMode] = useState<Mode>(initialPending === null ? 'cart' : 'confirming');
  const [scan, setScan] = useState('');
  const [searchText, setSearchText] = useState('');
  const [message, setMessage] = useState<Message>(
    initialPending === null ? null : { kind: 'warning', text: 'Conferindo a última venda…' },
  );
  const [register, setRegister] = useState<Extract<SaleEntry, { kind: 'register' }> | null>(null);
  /** Leituras feitas com a venda anterior gravando ou o cadastro rápido aberto. */
  const [waiting, setWaiting] = useState(() => loadWaiting(window.sessionStorage));
  /** Leituras que não valeram: ficam escritas até a pessoa ver. */
  const [missed, setMissed] = useState<{ scans: number; text: string } | null>(null);
  const [payments, setPayments] = useState<PaymentInput[]>([]);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);
  /** O total, o valor digitado e por que ele não valeu, quando o pagamento abriu. */
  const [paymentStart, setPaymentStart] = useState<{
    totalCents: number;
    typed: string;
    error: string | null;
  }>({ totalCents: 0, typed: '', error: null });
  const [retries, setRetries] = useState(0);
  /** Troco da venda que está sendo gravada. */
  const [sendingChange, setSendingChange] = useState(0);
  // A última venda gravada: o comprovante, ou uma linha com o troco se já há outro produto.
  const [lastResult, setLastResult] = useState<FinalizeResult | null>(null);
  // Quando o comprovante apareceu: o Enter vazio logo depois não o apaga.
  const receiptShownAt = useRef<number | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  /** O S de "Limpar tudo?" espera para ver se era o leitor. */
  const clearing = useRef<number | null>(null);
  const linesRef = useRef(lines);
  /** Os carrinhos que vieram do armazenamento (outra aba pode mandar vários de uma vez). */
  const fromStorage = useRef(new WeakSet<CartLine[]>());
  const mounted = useMounted();
  const checkSeq = useRef(0);
  const pendingChecked = useRef(false);
  // Com a troca rápida (F12) aberta, a venda não trata teclas nem puxa o foco.
  const switchOpen = useQuickSwitchOpen();
  const { report: reportCash } = useCashStatus();
  const onCash = useRef<(status: CashStatus) => void>(() => undefined);

  const applied = useMemo(
    () => cartPromotions(lines, catalog, promotions),
    [lines, catalog, promotions],
  );
  const total = cartTotalCents(lines) - applied.discountCents;
  const warnings = useMemo(
    () => stockLabels(check?.lines ?? [], check?.result.lines ?? []),
    [check],
  );
  const problemAt =
    problem === null ? -1 : lines.findIndex((line) => lineKey(line) === problem.key);
  const news = priceNewsText(priceNews, lines);

  useEffect(() => {
    linesRef.current = lines;
    // O que veio do armazenamento não volta para ele: esta aba, só acompanhando, apagava o
    // produto que a outra tinha acabado de pôr.
    if (!fromStorage.current.has(lines)) saveCart(window.localStorage, lines);
  }, [lines]);
  useEffect(() => {
    saveWaiting(window.sessionStorage, waiting);
  }, [waiting]);

  // O campo de leitura fica com o foco enquanto a tela está no carrinho. Foco e teclas se
  // ligam logo depois de a tela mudar (layout effect), sem intervalo em que uma tecla
  // apertada rápido (Esc duas vezes, leitor logo depois de finalizar) se perca. Sem rolar a
  // página: com muitos produtos, o clique numa linha a levava para o topo.
  useLayoutEffect(() => {
    if (mode === 'cart' && !switchOpen) scanRef.current?.focus({ preventScroll: true });
  });

  // Foco perdido por um clique fora (barra de cima, faixa do caixa, espaço vazio): a tecla de
  // digitar (o leitor) e o clique devolvem o foco ao campo de leitura.
  useEffect(() => {
    if (mode !== 'cart' || switchOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (shouldReclaimFocus(event, document.activeElement?.tagName)) scanRef.current?.focus();
    };
    const onPointerUp = (): void => {
      if (!isTypingTag(document.activeElement?.tagName)) {
        scanRef.current?.focus({ preventScroll: true });
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [mode, switchOpen]);

  const applyCatalog = useCallback(
    (response: CatalogResponse) => {
      catalog.apply(response);
      setLines((current) => refreshLines(current, catalog));
      setPromotions(response.promotions);
      setCatalogReady(true);
    },
    [catalog],
  );

  const refreshCatalog = useCallback(
    (full: boolean, background = false) => {
      const url =
        full || catalog.cursor === ''
          ? '/api/sales/catalog'
          : `/api/sales/catalog?since=${encodeURIComponent(catalog.cursor)}`;
      apiGet<CatalogResponse>(url, { background })
        .then(applyCatalog)
        .catch(() => undefined);
    },
    [catalog, applyCatalog],
  );

  useEffect(() => {
    // A primeira carga tenta de novo até vir: sem ela, as leituras eram recusadas
    // ("Ainda carregando os produtos") até a carga do minuto seguinte.
    let cancelled = false;
    void retryUntilLoaded(() => apiGet<CatalogResponse>('/api/sales/catalog'), {
      wait,
      delayMs: FIRST_LOAD_RETRY_MS,
      cancelled: () => cancelled,
    }).then((response) => {
      if (response !== null && !cancelled) applyCatalog(response);
    });
    return () => {
      cancelled = true;
    };
  }, [applyCatalog]);

  const applyCash = useCallback(
    (status: CashStatus, background = false) => {
      setCash(status);
      reportCash(status);
      onCash.current(status);
      if (status.open === null) {
        setRecent([]);
        return;
      }
      const url = `/api/sales?cashSessionId=${String(status.open.id)}&limit=5`;
      apiGet<{ sales: SaleSummary[] }>(url, { background })
        .then((response) => {
          setRecent(response.sales);
        })
        .catch(() => undefined);
    },
    [reportCash],
  );

  const refreshCash = useCallback(
    (background = false) => {
      apiGet<CashStatus>('/api/cash/status', { background })
        .then((status) => {
          applyCash(status, background);
        })
        .catch(() => undefined);
    },
    [applyCash],
  );

  // A primeira consulta do caixa tenta de novo até vir: antes, uma falha deixava a
  // tela em "Carregando…" para sempre.
  useEffect(() => {
    let cancelled = false;
    void retryUntilLoaded(() => apiGet<CashStatus>('/api/cash/status'), {
      wait,
      delayMs: FIRST_LOAD_RETRY_MS,
      cancelled: () => cancelled,
      onFailure: () => {
        setCashRetrying(true);
      },
    }).then((status) => {
      if (status === null || cancelled) return;
      setCashRetrying(false);
      applyCash(status);
    });
    return () => {
      cancelled = true;
    };
  }, [applyCash]);

  // A cada minuto, sozinha: o que mudou no cadastro e o caixa, que pode ter sido aberto ou
  // fechado em outro aparelho. Não conta como uso da sessão.
  useEffect(() => {
    const timer = window.setInterval(() => {
      refreshCatalog(false, true);
      refreshCash(true);
    }, REFRESH_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [refreshCatalog, refreshCash]);

  /** Produto que não pode ser vendido: ao aparecer, fica marcado, para o Del tirar o certo. */
  const showProblem = (checked: readonly CartLine[], found: CartProblem | null): void => {
    if (found !== null && found.key !== problem?.key) {
      setSelected(checked.findIndex((line) => lineKey(line) === found.key));
    }
    setProblem(found);
  };

  const onChecked = useEffectEvent((checked: CartLine[], result: SaleCheck) => {
    const changed = result.lines.filter((line) => line.priceChanged);
    if (changed.length > 0) {
      setLines((current) => applyPrices(current, changed));
      setPriceNews((before) => addPriceNews(before, changedPrices(checked, changed)));
    }
    // Combos ou preços diferentes dos da tela: o catálogo da tela está velho.
    const local = cartPromotions(checked, catalog, catalog.promotions).discountCents;
    if (changed.length > 0 || result.discountCents !== local) refreshCatalog(false);
    if (cash !== null && result.cashOpen !== (cash.open !== null)) refreshCash();
    setCheck({ lines: checked, result });
    showProblem(checked, result.blocked ? stockProblem(checked, result.lines) : null);
  });

  const onCheckFailed = useEffectEvent((checked: CartLine[], reason: unknown) => {
    const refusedLine = reason instanceof ApiError ? refusedLineProblem(checked, reason) : null;
    if (refusedLine === null) return;
    showProblem(checked, refusedLine);
    // O código pode ser de outro produto agora: sem o catálogo novo, passar de novo punha o
    // mesmo produto errado, por até um minuto.
    refreshCatalog(false);
  });

  // Conferência em segundo plano: preço atual, estoque e produto ainda vendável.
  useEffect(() => {
    checkSeq.current += 1;
    const seq = checkSeq.current;
    if (lines.length === 0) return;
    const timer = window.setTimeout(() => {
      apiSend<{ check: SaleCheck }>(
        'POST',
        '/api/sales/check',
        { lines: toRequestLines(lines) },
        { saves: false },
      )
        .then(({ check: result }) => {
          if (seq === checkSeq.current) onChecked(lines, result);
        })
        .catch((reason: unknown) => {
          if (seq === checkSeq.current) onCheckFailed(lines, reason);
        });
    }, CHECK_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [lines, checkRound]);

  /**
   * A tela fica com o carrinho guardado, que é o que vale: outra aba pode ter mudado ou
   * concluído esta venda enquanto ela era enviada daqui.
   */
  const syncCart = useCallback((): CartLine[] => {
    const cart = loadCart(window.localStorage);
    fromStorage.current.add(cart);
    setLines(cart);
    setSelected((current) => Math.min(current, cart.length - 1));
    return cart;
  }, []);

  /** Tira da tela os produtos de uma venda que já foi gravada ou guardada. */
  const dropSold = useCallback(
    (clientId: string, sold: readonly SaleLineRequest[]): CartAfterSale => {
      const cart = clearSoldCart(window.localStorage, clientId, sold);
      syncCart();
      return cart;
    },
    [syncCart],
  );

  /** O servidor recusou a venda: nada foi gravado, e os produtos continuam na tela. */
  const refused = useCallback(
    (request: SaleRequest, error: ApiError, meta: PendingMeta | null) => {
      if (!mounted.current) {
        // Ninguém está vendo: sem ficar na lista, a venda recusada sumia calada, com o dinheiro
        // na gaveta.
        store.keep(request, meta);
        clearSoldCart(window.localStorage, request.clientId, request.lines);
        return;
      }
      const cart = syncCart();
      const backToCart = (text: string, found: CartProblem | null = null): void => {
        setPayments([]);
        setMode('cart');
        setMessage({ kind: 'error', text });
        setProblem(found);
        if (found !== null) setSelected(cart.findIndex((line) => lineKey(line) === found.key));
      };
      if (error.code === 'SALE_ID_REUSED') {
        const { saleId, lines: sold } = error.details ?? {};
        const after = dropSold(request.clientId, (sold ?? []) as SaleLineRequest[]);
        backToCart(
          'Esta venda já tinha entrado, com outros produtos ou outra forma de pagamento' +
            (typeof saleId === 'number' ? `: é a nº ${String(saleId)}.` : '.') +
            ' Confira em Últimas vendas.' +
            (after === 'kept' ? ' Na tela ficou só o que não estava nela.' : ''),
        );
        refreshCash();
        return;
      }
      if (cart.length === 0 || cartClientId(window.localStorage) !== request.clientId) {
        // Pendente de antes cujos produtos não estão mais na tela: não pode sumir, e
        // fica com a data em que foi feita.
        store.keep(request, meta);
        backToCart(
          `Uma venda não entrou e ficou para conferir. ${withoutLineNumber(error.message)}`,
        );
        return;
      }
      setPayments(request.payments);
      switch (error.code) {
        case 'SALE_PRICE_CHANGED': {
          const changes = (error.details?.lines ?? []) as {
            index: number;
            newPriceCents: number;
          }[];
          const prices = changes.map((change) => ({
            index: change.index,
            unitPriceCents: change.newPriceCents,
          }));
          const next = applyPrices(cart, prices);
          setLines(next);
          setPriceNews((before) => addPriceNews(before, changedPrices(cart, prices)));
          setPaymentNotice(priceChangedNotice(next, catalog, catalog.promotions));
          setMode('payment');
          return;
        }
        case 'SALE_TOTAL_CHANGED': {
          // Combo mudou, entrou ou saiu durante a venda: recarrega os combos e confere de novo.
          const newTotal = error.details?.totalCents;
          refreshCatalog(true);
          setPaymentNotice(
            'Um combo mudou.' +
              (typeof newTotal === 'number' ? ` O total agora é ${formatBRL(newTotal)}.` : ''),
          );
          setMode('payment');
          return;
        }
        case 'CASH_NOT_OPEN':
          backToCart(
            'A venda não foi gravada: o caixa está fechado. Abra o caixa e receba de novo.',
          );
          refreshCash();
          return;
        case 'SALE_STOCK_INSUFFICIENT': {
          // A linha fica marcada: antes, o aviso sumia e dava para receber de novo.
          const short = stockProblem(cart, (error.details?.lines ?? []) as SaleCheck['lines']);
          backToCart(short === null ? error.message : 'A venda não foi gravada.', short);
          return;
        }
      }
      const refusedLine = refusedLineProblem(cart, error);
      if (refusedLine !== null) {
        backToCart('A venda não foi gravada.', refusedLine);
        refreshCatalog(false);
        return;
      }
      setPaymentNotice(error.message);
      setMode('payment');
    },
    [refreshCash, refreshCatalog, syncCart, dropSold, catalog, store, mounted],
  );

  // Envia e espera a resposta definitiva (reenvia sozinho enquanto não houver).
  const submit = useCallback(
    (request: SaleRequest, businessDate: string | null) => {
      let cart: CartAfterSale = 'empty';
      setSendingChange(pendingChangeCents(request));
      void submitSale<FinalizeResult>(request, {
        send: (sale) => apiSend<FinalizeResult>('POST', '/api/sales', sale, SALE_REQUEST),
        store,
        wait,
        onRetry: (attempt) => {
          setRetries(attempt);
        },
        retryDelayMs: RETRY_DELAY_MS,
        businessDate,
        stopped: () => !mounted.current,
        // No mesmo passo em que a pendente sai: a tela pode já ter saído.
        afterDone: () => {
          cart = dropSold(request.clientId, request.lines);
        },
      }).then((outcome) => {
        if (outcome.kind === 'left') return;
        if (outcome.kind === 'stuck') {
          setStuckError(outcome.error);
          setMode('stuck');
          return;
        }
        if (outcome.kind === 'refused') refused(request, outcome.error, outcome.meta);
        // A venda que estava na lista para conferir sai dela quando tem resposta.
        setSetAside(store.setAsideList());
        if (outcome.kind === 'refused') return;
        setLastResult(outcome.result);
        receiptShownAt.current = Date.now();
        setPayments([]);
        setPaymentNotice(null);
        setMessage(cart === 'kept' ? { kind: 'ok', text: KEPT_TEXT } : null);
        setMode('cart');
        refreshCash();
        refreshCatalog(false);
      });
    },
    [store, refused, dropSold, refreshCash, refreshCatalog, mounted],
  );

  // A pendente de antes vai sozinha só no mesmo dia de caixa; senão, pergunta. A
  // decisão sai da primeira resposta do caixa (refreshCash chama o que estiver aqui).
  useEffect(() => {
    onCash.current = (status) => {
      if (pendingChecked.current || initialPending === null) return;
      pendingChecked.current = true;
      const openDate = status.open?.businessDate ?? null;
      if (pendingNeedsQuestion(initialMeta ?? { savedAt: null, businessDate: null }, openDate)) {
        setMessage(null);
        setMode('pending-ask');
        return;
      }
      submit(initialPending, openDate);
    };
  }, [submit, initialPending, initialMeta]);

  /**
   * A venda da janela já teve resposta em outra aba: a tela fica com o carrinho guardado. Antes,
   * ela voltava como venda nova, e entrava duas vezes.
   */
  const alreadyAnswered = (): void => {
    syncCart();
    setSetAside(store.setAsideList());
    setStuckError(null);
    setPayments([]);
    setMode('cart');
    setMessage({
      kind: 'warning',
      text: 'Esta venda já teve resposta: veja em Últimas vendas se ela entrou.',
    });
    refreshCash();
  };

  /**
   * Tira a pendente da fila automática e guarda na lista para conferir. Os produtos saem
   * da tela com ela: ficando, eles se misturavam com os do próximo cliente, e a venda guardada
   * sumia da lista sem ter entrado.
   */
  const putAside = (text: string): void => {
    const pending = store.load();
    if (pending === null) {
      alreadyAnswered();
      return;
    }
    store.setAside();
    setSetAside(store.setAsideList());
    const cart = dropSold(pending.clientId, pending.lines);
    setStuckError(null);
    setPayments([]);
    setMode('cart');
    setMessage({ kind: 'warning', text: cart === 'kept' ? `${text} ${KEPT_TEXT}` : text });
    // A mensagem manda olhar "Últimas vendas": sem recarregar, a venda que entrou não estava
    // lá, e era cobrada de novo.
    refreshCash();
  };

  /** Envia de novo uma venda guardada: se ela já entrou, o servidor diz qual é. */
  const sendAside = ({ request }: SetAsideSale): void => {
    const recorded = (text: string, sold: readonly SaleLineRequest[] = request.lines): void => {
      store.dropSetAside(request.clientId);
      setSetAside(store.setAsideList());
      // Os produtos que ficaram na tela eram desta mesma venda; o que veio depois, não.
      const cart = dropSold(request.clientId, sold);
      // Só o que era da venda anterior fecha: "Produto novo" fechava com o que se digitava.
      if (cart !== 'other') {
        setMode((now) => (now === 'payment' || now === 'clear' ? 'cart' : now));
      }
      setMessage({ kind: 'ok', text: cart === 'kept' ? `${text} ${KEPT_TEXT}` : text });
      refreshCash();
      refreshCatalog(false);
    };
    setSendingAside(true);
    setMessage(null);
    apiSend<FinalizeResult>('POST', '/api/sales', request, SALE_REQUEST)
      .then(({ sale, replayed }) => {
        recorded(
          replayed
            ? `A venda já tinha entrado: é a nº ${String(sale.id)}.`
            : `Venda gravada agora: nº ${String(sale.id)}.`,
        );
      })
      .catch((reason: unknown) => {
        const text = withoutLineNumber(errorText(reason, 'Não deu para enviar. Tente de novo.'));
        const code = reason instanceof ApiError ? reason.code : '';
        const refusedNow =
          reason instanceof ApiError && reason.status >= 400 && reason.status < 500;
        if (code === 'SALE_ID_REUSED') {
          const sold = reason instanceof ApiError ? reason.details?.lines : undefined;
          recorded(
            'A venda já tinha entrado, com outros produtos ou outra forma de pagamento.',
            sold as SaleLineRequest[] | undefined,
          );
        } else if (code === 'CASH_NOT_OPEN') {
          setMessage({
            kind: 'error',
            text: 'O caixa está fechado. Abra o caixa e envie de novo.',
          });
          refreshCash();
        } else {
          setMessage({
            kind: 'error',
            text: refusedNow
              ? `A venda não entrou. ${text} Refaça a venda e depois clique em “Já conferi”.`
              : text,
          });
        }
      })
      .finally(() => {
        setSendingAside(false);
      });
  };

  // A mesma venda em duas abas do navegador: o que muda numa aparece na outra.
  const onStorage = useEffectEvent((event: StorageEvent) => {
    if (event.key === SET_ASIDE_KEY) setSetAside(store.setAsideList());
    if (event.key === PENDING_SALE_KEY && store.load() === null) {
      if (mode === 'stuck' || mode === 'pending-ask') alreadyAnswered();
    }
    if (event.key !== CART_KEY || mode === 'confirming' || mode === 'stuck') return;
    if (syncCart().length === 0 && (mode === 'payment' || mode === 'clear')) {
      setMode('cart');
      setMessage({ kind: 'warning', text: 'Esta venda foi concluída ou limpa em outra aba.' });
    }
  });
  useEffect(() => {
    const listener = (event: StorageEvent): void => {
      onStorage(event);
    };
    window.addEventListener('storage', listener);
    return () => {
      window.removeEventListener('storage', listener);
    };
  }, []);

  /** A leitura não valeu. A mensagem fica: a leitura seguinte a apagava, e faltava um produto. */
  const miss = (text: string): void => {
    setMissed((now) => ({ scans: (now?.scans ?? 0) + 1, text }));
  };

  const add = (item: Omit<CartLine, 'packs'>, packs: number, scanned = false): void => {
    try {
      const result = addToCart(linesRef.current, item, packs);
      if (linesRef.current.length === 0) {
        setPriceNews([]);
        if (receiptWasRead(receiptShownAt.current, Date.now())) setLastResult(null);
      }
      // Vale já, sem esperar o desenho da tela: duas leituras no mesmo instante partiam do mesmo
      // carrinho, e uma se perdia.
      linesRef.current = result.lines;
      setLines(result.lines);
      // "Tire o produto (Del)": a marca fica nele, e não no que foi lido depois.
      setSelected(problemAt === -1 ? result.index : problemAt);
      setCleared(null);
      setMessage(null);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (scanned) miss(text);
      else setMessage({ kind: 'error', text });
    }
  };

  /** Busca pelo nome (F2), com o que já estava no campo: "3*" ou um pedaço do nome. */
  const openSearch = (text: string): void => {
    setSearchText(text);
    setScan('');
    setMessage(null);
    setMode('search');
  };

  /** Faz o que foi lido (`scanned`) ou digitado no campo. */
  const enter = (entry: SaleEntry, text: string, scanned = false): void => {
    switch (entry.kind) {
      case 'empty':
        return;
      case 'quantity':
        setMessage({
          kind: 'ok',
          text: `Agora passe o produto: ${entry.packs === 1 ? 'entra 1' : `entram ${String(entry.packs)}`}.`,
        });
        return;
      case 'add':
        add(lineFromMatch(entry.match), entry.packs, scanned);
        return;
      case 'search':
        openSearch(text);
        return;
      case 'register':
        setMessage(null);
        setRegister(entry);
        setMode('register');
        return;
      case 'error':
        if (scanned) miss(entry.message);
        else setMessage({ kind: 'error', text: entry.message });
    }
  };

  /** Enter no campo: o código digitado à mão. */
  const onScan = (event: SyntheticEvent): void => {
    event.preventDefault();
    const text = scan.trim();
    if (text === '') {
      if (missed !== null) setMissed(null);
      else if (canDismissReceipt(receiptShownAt.current, Date.now())) setLastResult(null);
      return;
    }
    if (!catalogReady) {
      setMessage({
        kind: 'error',
        text: 'Os produtos ainda estão carregando. Tecle Enter de novo.',
      });
      return;
    }
    const entry = readEntry(text, catalog, true);
    enter(entry, text);
    // Com erro, o texto fica marcado para corrigir: o que se digita em seguida o troca.
    if (entry.kind === 'error') scanRef.current?.select();
    else if (entry.kind !== 'quantity') setScan('');
  };

  /** O que o leitor mandou. */
  const enterScanned = (text: string): void => {
    enter(readEntry(text, catalog, false), text, true);
  };

  useScanner(({ code, before }) => {
    const text = scannedText([before, scan], code);
    const wait = (): void => {
      setWaiting((current) => [...current, { text, after: store.load()?.clientId ?? null }]);
    };
    if (mode === 'payment') {
      setPaymentNotice(
        'Esta venda ainda não foi concluída. Para pôr mais um produto, tecle Esc e passe de novo.',
      );
    } else if (mode === 'register') {
      // O mesmo produto de novo: a janela aberta já é a dele.
      if (code !== register?.code) wait();
    } else if (
      mode === 'confirming' ||
      mode === 'stuck' ||
      mode === 'pending-ask' ||
      !catalogReady ||
      cash === null
    ) {
      wait();
    } else {
      setScan('');
      setMode('cart');
      enterScanned(text);
    }
  });

  // As leituras que esperavam entram uma a uma (uma delas pode abrir o cadastro rápido), menos
  // enquanto a venda do cliente anterior estiver na tela.
  const enterNext = useEffectEvent((text: string) => {
    setWaiting((current) => current.slice(1));
    enterScanned(text);
  });
  const nextWaiting = waiting[0];
  useEffect(() => {
    if (mode !== 'cart' || !catalogReady || cash === null || nextWaiting === undefined) return;
    if (waitsForSale(window.localStorage, nextWaiting)) return;
    const timer = window.setTimeout(() => {
      enterNext(nextWaiting.text);
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [mode, catalogReady, cash, nextWaiting, waiting.length, lines]);

  /** Abre o pagamento, com a forma já escolhida se a pessoa teclou F6 a F9 sem o F4. */
  const openPayment = (method: PaymentMethod | null): void => {
    // "3*" sozinho era do próximo produto, e não um valor.
    const typed = splitQuantity(scan).rest === '' ? '' : scan.trim();
    const typedCents = parseBRL(typed);
    // "5o" valia como campo vazio, e a forma completava o total, sem troco.
    const unread = typed !== '' && typedCents === null;
    const chosen = method === null || unread ? null : setPayment([], method, typedCents, total);
    const used = chosen?.ok === true;
    setPayments(used ? chosen.payments : []);
    setPaymentNotice(null);
    setPaymentStart({
      totalCents: total,
      typed: used ? '' : typed,
      error: unread ? NOT_A_VALUE : chosen?.ok === false ? chosen.error : null,
    });
    setScan('');
    setMessage(null);
    // O troco da venda anterior não fica ao lado do desta.
    setLastResult(null);
    // A resposta do caixa pode chegar com outra janela já aberta.
    setMode((current) => (current === 'cart' ? 'payment' : current));
  };

  const receive = (method: PaymentMethod | null = null): void => {
    if (lines.length === 0) {
      setMessage({ kind: 'error', text: 'Passe um produto primeiro.' });
    } else if (problemAt !== -1) {
      // O motivo já está na tela. Marca o produto, para o Del tirar o certo, e confere de novo:
      // o cadastro ou o estoque pode ter sido acertado agora.
      setSelected(problemAt);
      setCheckRound((round) => round + 1);
    } else if (cash !== null && cash.open !== null) {
      openPayment(method);
    } else {
      // Pode ter sido aberto agora, em outro aparelho.
      apiGet<CashStatus>('/api/cash/status')
        .then((status) => {
          applyCash(status);
          if (status.open !== null) openPayment(method);
          else setMessage({ kind: 'error', text: 'Abra o caixa para vender.' });
        })
        .catch((reason: unknown) => {
          setMessage({ kind: 'error', text: errorText(reason, 'Não deu para conferir o caixa.') });
        });
    }
  };

  const clearCart = (): void => {
    setCleared({ lines, clientId: cartClientId(window.localStorage) });
    setLines([]);
    setSelected(-1);
    setScan('');
    setMessage(null);
    setMissed(null);
    setLastResult(null);
    setMode('cart');
  };

  const undoClear = (): void => {
    if (cleared === null) return;
    restoreCart(window.localStorage, cleared.lines, cleared.clientId);
    setLines(cleared.lines);
    setSelected(cleared.lines.length - 1);
    setCleared(null);
    setMessage(null);
  };

  /** Tira o produto marcado (Del ou o botão). */
  const removeSelected = (): void => {
    const removed = lines[selected];
    if (removed === undefined) return;
    const next = removeLine(lines, selected);
    setLines(next);
    setSelected(Math.min(selected, next.length - 1));
    setMessage(null);
    if (lineKey(removed) === problem?.key) setProblem(null);
  };

  // Teclas do carrinho.
  const onCartKey = useEffectEvent((event: KeyboardEvent) => {
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    if (plain && BROWSER_KEYS.has(event.key)) event.preventDefault();
    if ((mode !== 'cart' && mode !== 'clear') || switchOpen || isNumpadOff(event)) return;
    if (mode === 'clear') {
      // O S espera um instante: outra tecla logo atrás é o leitor, e um código com S limpava a
      // venda, sem volta.
      const waited = clearing.current !== null;
      if (clearing.current !== null) window.clearTimeout(clearing.current);
      clearing.current = null;
      const action = clearDialogAction(event.key);
      if (action === null || waited) return;
      event.preventDefault();
      if (action === 'cancel') setMode('cart');
      else {
        clearing.current = window.setTimeout(() => {
          clearing.current = null;
          clearCart();
        }, SCAN_MAX_GAP_MS + 20);
      }
      return;
    }
    const method = PAYMENT_KEYS[event.key];
    if (event.key === 'F2') {
      event.preventDefault();
      openSearch(scan);
    } else if (event.key === 'F4' || method !== undefined) {
      event.preventDefault();
      receive(method ?? null);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected((current) => Math.min(current + 1, lines.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected((current) => (current < 0 ? lines.length - 1 : Math.max(current - 1, 0)));
    } else if (event.key === 'Delete' && scan === '') {
      event.preventDefault();
      // Segurada, a tecla repete: esvaziava a venda inteira sem perguntar.
      if (!event.repeat) removeSelected();
    } else if (event.key === 'Escape' && (scan !== '' || missed !== null)) {
      // Primeiro apaga o que foi digitado; só com o campo vazio pergunta se limpa.
      event.preventDefault();
      setScan('');
      setMessage(null);
      setMissed(null);
    } else if (event.key === 'Escape' && lines.length > 0) {
      event.preventDefault();
      setMode('clear');
    } else if (
      event.key.toLowerCase() === 'z' &&
      event.ctrlKey &&
      scan === '' &&
      cleared !== null
    ) {
      event.preventDefault();
      undoClear();
    }
  });
  useLayoutEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      onCartKey(event);
    };
    window.addEventListener('keydown', listener);
    return () => {
      window.removeEventListener('keydown', listener);
    };
  }, []);

  const confirmSale = (): void => {
    setPaymentStart({ totalCents: total, typed: '', error: null });
    setMissed(null);
    setMode('confirming');
    setRetries(0);
    submit(
      {
        clientId: cartClientId(window.localStorage),
        lines: toRequestLines(lines),
        payments,
        expectedTotalCents: total,
      },
      cash?.open?.businessDate ?? null,
    );
  };

  const resend = (): void => {
    const request = store.load();
    if (request === null) {
      alreadyAnswered();
      return;
    }
    setStuckError(null);
    setMessage(null);
    setMode('confirming');
    setRetries(0);
    submit(request, cash?.open?.businessDate ?? null);
  };

  if (cash === null) {
    return (
      <p className={cashRetrying ? 'field-warning centered' : 'soft centered'} role="status">
        {cashRetrying ? 'O servidor não respondeu. Tentando de novo…' : 'Carregando…'}
      </p>
    );
  }

  const open = cash.open;
  // O fardo conta 1, como em Caixa e em Procurar venda.
  const itemCount = lines.reduce((sum, line) => sum + line.packs, 0);
  const paying = mode === 'payment';
  /** Leituras do próximo cliente, com a venda anterior de volta na tela. */
  const held = waiting.filter((item) => waitsForSale(window.localStorage, item)).length;
  const totalText = amount(total);
  // O clique nos botões não tira o foco do campo de leitura.
  const keepFocus = (event: MouseEvent): void => {
    event.preventDefault();
  };

  return (
    <div className="sale">
      <div className="sale-main">
        {open === null && (
          <div className="card card-header">
            <h2>O caixa está fechado</h2>
            <OpenCashLink className="button primary" />
          </div>
        )}
        <form className="sale-scan" onSubmit={onScan}>
          <input
            ref={scanRef}
            aria-label="Código do produto"
            placeholder="Passe o produto no leitor"
            autoComplete="off"
            value={scan}
            disabled={mode !== 'cart'}
            onChange={(e) => {
              setScan(e.target.value);
            }}
          />
        </form>
        {lines.length > 0 && lastResult !== null && (
          <p className="form-ok" role="status">
            {saleDoneText(lastResult.sale)}
          </p>
        )}
        {message !== null && (
          <p
            className={MESSAGE_CLASS[message.kind]}
            role={message.kind === 'ok' ? 'status' : 'alert'}
          >
            {message.text}
          </p>
        )}
        {missed !== null && (
          <p className="form-error long-text" role="alert">
            {missed.scans === 1
              ? 'Uma leitura não entrou: '
              : `${String(missed.scans)} leituras não entraram. A última: `}
            {missed.text} Confira se falta algum produto e tecle Enter.
          </p>
        )}
        {(mode === 'cart' || paying) && <WaitingNote scans={held} />}
        {problem !== null && problemAt !== -1 && (
          <p className="form-error" role="alert">
            {problem.text}
          </p>
        )}
        {news !== null && (
          <p className="field-warning" role="alert">
            {news}
          </p>
        )}
        {lines.length > 0 ? (
          <CartTable
            lines={lines}
            selected={selected}
            warnings={warnings}
            problem={problem}
            promotions={applied}
            onSelect={setSelected}
          />
        ) : lastResult !== null ? (
          <Receipt result={lastResult} />
        ) : (
          <div className="sale-empty">
            <p className="soft">Nenhum produto ainda.</p>
            {cleared !== null && (
              <button type="button" onMouseDown={keepFocus} onClick={undoClear}>
                Trazer a venda de volta <kbd>Ctrl Z</kbd>
              </button>
            )}
          </div>
        )}
        {!paying && (
          <div className="row sale-keys" role="group" aria-label="Teclas">
            <button
              type="button"
              onMouseDown={keepFocus}
              onClick={() => {
                openSearch(scan);
              }}
            >
              <kbd>F2</kbd> Buscar pelo nome
            </button>
            {lines.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={selected < 0}
                  onMouseDown={keepFocus}
                  onClick={removeSelected}
                >
                  <kbd>Del</kbd> Tirar
                </button>
                <button
                  type="button"
                  onMouseDown={keepFocus}
                  onClick={() => {
                    setMode('clear');
                  }}
                >
                  <kbd>Esc</kbd> Limpar tudo
                </button>
              </>
            )}
            <span className="soft">
              Para vender 3 iguais: <kbd>3*</kbd> e o leitor
            </span>
          </div>
        )}
      </div>

      <aside className="sale-side">
        <section className="tag" aria-label="Total da venda">
          <p>Total{lines.length > 0 && ` · ${count(itemCount, 'item', 'itens')}`}</p>
          <p className={priceSize(totalText)}>
            <small>R$</small>
            {totalText}
          </p>
        </section>
        {paying ? (
          <PaymentPanel
            totalCents={total}
            payments={payments}
            notice={
              paymentNotice ??
              // Preço ou combo mudou com o pagamento aberto: o troco mudava calado.
              (total === paymentStart.totalCents
                ? null
                : `O total mudou: agora é ${formatBRL(total)}.`)
            }
            suspended={switchOpen}
            initialTyped={paymentStart.typed}
            initialError={paymentStart.error}
            onPayments={setPayments}
            onFinish={confirmSale}
            onBack={() => {
              setMode('cart');
            }}
          />
        ) : (
          <button
            type="button"
            className="primary big"
            disabled={lines.length === 0 || open === null}
            onMouseDown={keepFocus}
            onClick={() => {
              receive();
            }}
          >
            Receber <kbd>F4</kbd>
          </button>
        )}
        {!paying && setAside.length > 0 && (
          <SetAsideCard
            sales={setAside}
            catalog={catalog}
            sending={sendingAside}
            onSend={sendAside}
            onDrop={(item) => {
              store.dropSetAside(item.request.clientId);
              setSetAside(store.setAsideList());
            }}
          />
        )}
        {!paying && recent.length > 0 && (
          <section className="card sale-recent" aria-label="Últimas vendas">
            <h2>Últimas vendas</h2>
            <table className="table">
              <tbody>
                {recent.map((sale) => (
                  <tr
                    key={sale.id}
                    className={`opens${sale.status === 'cancelled' ? ' inactive' : ''}`}
                  >
                    <td className="nowrap">
                      <Link className="row-link" to={`/vendas/${String(sale.id)}`}>
                        {timeOf(sale.at)}
                      </Link>
                    </td>
                    <td>
                      {sale.status !== 'cancelled' &&
                        sale.methods.map((method) => PAYMENT_METHOD_LABELS[method]).join(', ')}{' '}
                      <SaleMark sale={sale} />
                    </td>
                    <td className="money">{amount(sale.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              <Link to="/caixa">Ver todas ou devolver</Link>
            </p>
          </section>
        )}
      </aside>

      {mode === 'search' && (
        <SearchDialog
          catalog={catalog}
          initial={searchText}
          onPick={(product, query) => {
            setMode('cart');
            const pick = lineFromSearch(catalog, query, product);
            add(pick.line, pick.packs);
          }}
          onClose={() => {
            setMode('cart');
          }}
        />
      )}
      {mode === 'register' && register !== null && (
        <QuickRegisterDialog
          code={register.code}
          codeWarning={register.warning}
          waiting={waiting.length}
          onSaved={(product, sell) => {
            const entry = toCatalogProduct(product);
            catalog.upsert(entry);
            const match = catalog.findByCode(register.code);
            setMode('cart');
            setRegister(null);
            if (!sell) {
              setMessage({
                kind: 'warning',
                text: `${product.name} foi cadastrado. Para vender, lance a mercadoria em Entrada.`,
              });
            } else if (match !== null) add(lineFromMatch(match), register.packs);
          }}
          onInactive={(productName) => {
            setMode('cart');
            setRegister(null);
            setMessage({
              kind: 'error',
              text:
                `${productName} está fora de linha. Para vender de novo, desmarque ` +
                '“Fora de linha” em Produtos.',
            });
          }}
          onCancel={() => {
            setMode('cart');
            setRegister(null);
          }}
        />
      )}
      {mode === 'clear' && (
        <Overlay label="Limpar a venda" onScan={passScan}>
          <div className="card form">
            <h2>Limpar tudo?</h2>
            <p>
              {lines.length === 1 ? 'O produto sai' : `Os ${String(lines.length)} produtos saem`} da
              venda.
            </p>
            <div className="actions">
              <button
                type="button"
                onClick={() => {
                  setMode('cart');
                }}
              >
                Voltar <kbd>Esc</kbd>
              </button>
              <button type="button" className="danger" onClick={clearCart}>
                Limpar <kbd>S</kbd>
              </button>
            </div>
          </div>
        </Overlay>
      )}
      {mode === 'pending-ask' && initialPending !== null && (
        <PendingAskDialog
          request={initialPending}
          meta={initialMeta}
          catalog={catalog}
          open={open}
          waiting={waiting.length}
          onSend={resend}
          onSetAside={() => {
            putAside('Venda guardada em “Vendas para conferir”.');
          }}
        />
      )}
      {mode === 'stuck' && (
        <StuckDialog
          problem={stuckError?.message ?? null}
          waiting={waiting.length}
          onRetry={resend}
          onSetAside={() => {
            putAside(
              'Venda guardada em “Vendas para conferir”. Quando o servidor voltar, clique em ' +
                '“Enviar de novo”.',
            );
          }}
        />
      )}
      {mode === 'confirming' && (
        <ConfirmingDialog retries={retries} changeCents={sendingChange} waiting={waiting.length} />
      )}
    </div>
  );
}
