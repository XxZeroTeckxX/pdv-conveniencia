// Cadastro rápido na venda: o código lido que não tem cadastro
// abre esta janela com nome, preço e categoria. O produto nasce com custo zero, sem estoque
// mínimo e sem controle de validade; o resto se completa depois na tela Produtos.
//
// O catálogo da tela só tem os produtos ativos e se atualiza a cada minuto: ao abrir, a
// janela pergunta ao servidor se o código já é de alguém. De um produto desativado,
// fecha e o aviso fica na barra da venda (um Enter de leitura não o apaga sem ser lido); de um ativo que a tela ainda não tinha (cadastrado agora em outro PC), põe direto
// na venda. Se a pessoa já começou a digitar, a janela não fecha sozinha: só avisa.
// O Enter leva ao campo que falta, e o aviso do código que parece errado vem logo, antes de
// alguém digitar o nome.
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react';
import { formatBRL, parseBRL, PRODUCT_NAME_MAX_LENGTH } from '@pdv/domain';
import { ApiError, apiGet, apiSend } from '../../api/client.ts';
import type { Category, Product, SettingsResponse } from '../../api/types.ts';
import { Overlay } from '../../components/Overlay.tsx';
import { newClientId } from '../../logic/pending-sale.ts';
import { count } from '../../logic/text.ts';

interface PendingCode {
  code: string;
  warning: string;
}

export function QuickRegisterDialog({
  code,
  codeWarning,
  waiting,
  onSaved,
  onInactive,
  onCancel,
}: {
  code: string;
  /** O código de barras parece errado (tamanho ou dígito verificador). */
  codeWarning: string | null;
  /** Produtos lidos com a janela aberta: entram na venda quando ela fechar. */
  waiting: number;
  /** `sell`: entra na venda. Com "Não deixar vender", o recém-cadastrado não tem estoque. */
  onSaved: (product: Product, sell: boolean) => void;
  /** O código é de um produto desativado (nome dele): a tela da venda fecha e avisa. */
  onInactive: (productName: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [categories, setCategories] = useState<Category[]>([]);
  const [confirm, setConfirm] = useState<PendingCode[] | null>(() =>
    codeWarning === null ? null : [{ code, warning: codeWarning }],
  );
  const [error, setError] = useState<string | null>(null);
  /** O mesmo em toda tentativa: o cadastro com a resposta perdida não fica em dobro. */
  const [clientId] = useState(() => newClientId());
  const nameRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  /** Ajustes › Loja diz para não vender sem estoque: entrar na venda a travava. */
  const [blocked, setBlocked] = useState(false);
  /** O código já é de um produto (a pessoa já tinha digitado): aviso fixo, sem cadastrar. */
  const [ownerNotice, setOwnerNotice] = useState<string | null>(null);
  /** A pessoa já digitou ou escolheu algo: a resposta do servidor não fecha a janela. */
  const touched = name !== '' || price !== '' || categoryId !== '';
  /** A janela já entregou um resultado: nada entra na venda duas vezes. */
  const resolved = useRef(false);
  /** Montada agora (o StrictMode monta duas vezes no DEV: não dá para usar só o resolved). */
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Esc ou Cancelar também é um resultado: uma resposta que chegue depois não vale. */
  const cancel = (): void => {
    resolved.current = true;
    onCancel();
  };

  useEffect(() => {
    apiGet<{ categories: Category[] }>('/api/categories')
      .then((response) => {
        setCategories(response.categories.filter((category) => category.active));
      })
      .catch(() => undefined);
    apiGet<SettingsResponse>('/api/settings')
      .then(({ settings }) => {
        setBlocked(settings.stockPolicy === 'block');
      })
      .catch(() => undefined);
  }, []);

  const found = useEffectEvent((product: Product) => {
    if (resolved.current) return;
    if (touched) {
      setOwnerNotice(
        product.active
          ? `Este código já é de ${product.name}. Tecle Esc e passe de novo.`
          : `Este código é de ${product.name}, que está fora de linha. Para vender de novo, ` +
              'desmarque “Fora de linha” em Produtos.',
      );
      return;
    }
    resolved.current = true;
    if (product.active) onSaved(product, true);
    else onInactive(product.name);
  });

  useEffect(() => {
    let cancelled = false;
    apiGet<{ product: Product }>(`/api/products/by-code/${encodeURIComponent(code)}`)
      .then(({ product }) => {
        if (!cancelled) found(product);
      })
      // Sem cadastro (404) ou sem rede: segue o cadastro rápido de sempre.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [code]);

  const save = (confirmed: string[] | undefined): void => {
    const priceCents = parseBRL(price);
    if (name.trim() === '') {
      setError('Escreva o nome do produto.');
      nameRef.current?.focus();
      return;
    }
    if (priceCents === null || priceCents === 0) {
      setError('Digite o preço. Exemplo: 5,50');
      priceRef.current?.focus();
      priceRef.current?.select();
      return;
    }
    setSaving(true);
    apiSend<{ product: Product }>('POST', '/api/products', {
      name,
      categoryId: categoryId === '' ? null : Number(categoryId),
      priceCents,
      refCost: 0,
      minStockMilli: 0,
      tracksExpiry: false,
      expiryAlertDays: null,
      codes: [{ code, factorMilli: 1000 }],
      clientId,
      ...(confirmed === undefined ? {} : { confirmedCodes: confirmed }),
    })
      .then(({ product }) => {
        // Janela fechada (Esc) antes da resposta: o produto fica cadastrado, mas não entra na
        // venda sozinho nem fecha outra janela aberta depois.
        if (resolved.current || !mounted.current) return;
        resolved.current = true;
        onSaved(product, !blocked);
      })
      .catch((reason: unknown) => {
        setSaving(false);
        if (reason instanceof ApiError && reason.code === 'CODE_NEEDS_CONFIRMATION') {
          setConfirm((reason.details?.codes as PendingCode[] | undefined) ?? []);
          return;
        }
        setError(
          reason instanceof ApiError ? reason.message : 'Não deu para cadastrar. Tente de novo.',
        );
      });
  };

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    // O Enter da leitura seguinte não apaga o aviso de que o código já é de alguém, nem tenta
    // um cadastro que o servidor recusaria.
    if (ownerNotice !== null) return;
    setError(null);
    save(confirm === null ? undefined : confirm.map((item) => item.code));
  };

  /** O Enter no nome vai para o preço, que ainda falta: o preço ia parar dentro do nome. */
  const enterOnName = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || name.trim() === '' || price.trim() !== '') return;
    event.preventDefault();
    priceRef.current?.focus();
  };

  /** Na lista de categorias, o navegador não envia o formulário com o Enter. */
  const enterOnCategory = (event: KeyboardEvent<HTMLSelectElement>): void => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };

  const typed = parseBRL(price);
  return (
    <Overlay label="Cadastro rápido" onEscape={cancel} onScan={() => false}>
      <form className="card form" onSubmit={submit}>
        <h2>Produto novo</h2>
        <p className="soft">Código {code}. O resto do cadastro fica para depois, em Produtos.</p>
        {confirm !== null && (
          <div className="field-warning" role="alert">
            {confirm.map((item) => (
              <p key={item.code}>
                {/* O código da janela já está escrito acima. */}
                {item.code === code ? '' : `${item.code}: `}
                {item.warning}
              </p>
            ))}
            <p>
              Está diferente da embalagem? Tecle Esc e passe de novo. Se está igual, pode cadastrar.
            </p>
          </div>
        )}
        <label>
          Nome
          <input
            ref={nameRef}
            autoFocus
            value={name}
            maxLength={PRODUCT_NAME_MAX_LENGTH}
            onKeyDown={enterOnName}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
        </label>
        <label>
          Preço
          <input
            ref={priceRef}
            inputMode="decimal"
            value={price}
            onChange={(e) => {
              setPrice(e.target.value);
              setError(null);
            }}
          />
          {typed !== null && typed > 0 && <span className="field-hint">{formatBRL(typed)}</span>}
        </label>
        <label>
          Categoria
          <select
            value={categoryId}
            onKeyDown={enterOnCategory}
            onChange={(e) => {
              setCategoryId(e.target.value);
            }}
          >
            <option value="">Sem categoria</option>
            {categories.map((category) => (
              <option key={category.id} value={String(category.id)}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        {waiting > 0 && (
          <p className="field-warning" role="status">
            {count(waiting, 'produto lido esperando', 'produtos lidos esperando')}:{' '}
            {waiting === 1 ? 'entra' : 'entram'} na venda quando você terminar este cadastro.
          </p>
        )}
        {blocked && (
          <p className="field-warning">
            A loja não vende sem estoque (Ajustes › Loja). Cadastre e, para vender, lance a
            mercadoria em Entrada.
          </p>
        )}
        {ownerNotice !== null && (
          <p className="form-error" role="alert">
            {ownerNotice}
          </p>
        )}
        {error !== null && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" onClick={cancel}>
            Cancelar <kbd>Esc</kbd>
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {confirm === null
              ? `Cadastrar${blocked ? '' : ' e vender'}`
              : `O código está certo, ${blocked ? 'cadastrar' : 'vender'}`}
          </button>
        </div>
      </form>
    </Overlay>
  );
}
