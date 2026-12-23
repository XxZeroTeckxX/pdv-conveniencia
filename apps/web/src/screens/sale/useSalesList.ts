// Uma lista de vendas do servidor, da mais nova para a mais antiga (Procurar venda e Caixa).
import { useCallback } from 'react';
import { apiGet } from '../../api/client.ts';
import type { SaleSummary } from '../../api/types.ts';
import { usePagedList, type ListPage, type PagedList } from '../../components/usePagedList.ts';

const idOf = (sale: SaleSummary): number => sale.id;

/** `filter` são os parâmetros da busca, já no formato do endereço. */
export function useSalesList(filter: string): PagedList<SaleSummary> {
  const fetchPage = useCallback(
    async (cursor: number | null, background: boolean): Promise<ListPage<SaleSummary>> => {
      const params = new URLSearchParams(filter);
      params.set('limit', '50');
      if (cursor !== null) params.set('beforeId', String(cursor));
      const page = await apiGet<{ sales: SaleSummary[]; nextBeforeId: number | null }>(
        `/api/sales?${params.toString()}`,
        { background },
      );
      return { items: page.sales, next: page.nextBeforeId };
    },
    [filter],
  );
  return usePagedList('vendas', fetchPage, idOf, 'Não consegui carregar as vendas.');
}
