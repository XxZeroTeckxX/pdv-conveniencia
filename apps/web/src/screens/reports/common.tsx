// Peças comuns das abas dos relatórios: carregar a resposta, baixar a planilha e
// mostrar só o começo de uma lista longa.
import { useCallback, useState, type ReactNode } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router';
import { formatQuantity } from '@pdv/domain';
import { apiGet } from '../../api/client.ts';
import { LoadError } from '../../components/Message.tsx';
import { useLive, type Live } from '../../components/useLive.ts';
import { amount } from '../../logic/text.ts';

/** A moldura da tela (título, abas e período) em volta do conteúdo da aba. */
export type Frame = (download: ReactNode, content: ReactNode) => ReactNode;

/** Busca o relatório do endereço, e o mantém em dia; trocar o endereço busca de novo. */
export function useReport<T>(url: string): Live<T> {
  const load = useCallback((background: boolean) => apiGet<T>(url, { background }), [url]);
  const live = useLive(load, 'Não consegui carregar o relatório.');
  // Pediu de novo e não veio: melhor o aviso do que números que podem estar velhos.
  return live.error === null ? live : { ...live, data: null };
}

/** Salva a planilha pelo navegador (no app do caixa, abre a janela "Salvar como"). */
function downloadCsv(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export function DownloadButton({ fileName, build }: { fileName: string; build: () => string }) {
  return (
    <button
      type="button"
      onClick={() => {
        downloadCsv(fileName, build());
      }}
    >
      Baixar planilha
    </button>
  );
}

/** Enquanto não há o que mostrar: "Carregando…", ou o erro com o botão de tentar de novo. */
export function LoadState({ loaded }: { loaded: Live<unknown> }): ReactNode {
  if (loaded.error !== null) return <LoadError text={loaded.error} onRetry={loaded.reload} />;
  return loaded.data === null ? <p className="soft">Carregando…</p> : null;
}

/** As telas em que a lista inteira estava aberta (a chave é a do histórico do navegador). */
const expanded = new Set<string>();

/** Mostra as primeiras `limit` linhas e o botão "Mostrar todos"; voltar à tela não a fecha. */
export function useShowAll<T>(rows: readonly T[], limit: number) {
  const { key } = useLocation();
  const back = useNavigationType() === NavigationType.Pop;
  const [all, setAll] = useState(() => back && expanded.has(key));
  const visible = all ? rows : rows.slice(0, limit);
  const more =
    rows.length > limit ? (
      <button
        type="button"
        onClick={() => {
          if (all) expanded.delete(key);
          else expanded.add(key);
          setAll(!all);
        }}
      >
        {all
          ? `Mostrar só os ${String(limit)} primeiros`
          : `Mostrar todos (${String(rows.length)})`}
      </button>
    ) : null;
  return { visible, more };
}

/** Valor de coluna, em vermelho se for negativo. */
export function Money({ cents }: { cents: number }) {
  return <span className={cents < 0 ? 'negative' : undefined}>{amount(cents)}</span>;
}

export const categoryLabel = (name: string | null): string => name ?? 'Sem categoria';

/** Quantidade em unidades; zero vira "—". */
export function quantityText(qtyMilli: number): string {
  if (qtyMilli === 0) return '—';
  const text = formatQuantity(Math.abs(qtyMilli), { fractional: qtyMilli % 1000 !== 0 });
  return qtyMilli < 0 ? `−${text}` : text;
}
