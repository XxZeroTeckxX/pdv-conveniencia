// Tela Relatórios: lucro, vendas por dia, mais vendidos e o valor do
// estoque. A aba, o período e a ordem ficam no endereço; o período é pela data do caixa.
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useStoreToday } from '../components/cash-status.ts';
import { PeriodPicker } from '../components/PeriodPicker.tsx';
import {
  readReportState,
  REPORT_TAB_LABELS,
  REPORT_TABS,
  reportSearch,
  TABS_WITH_PERIOD,
  type ReportState,
} from '../logic/reports.ts';
import type { Frame } from './reports/common.tsx';
import { ProfitTab } from './reports/ProfitTab.tsx';
import { SalesTab, TopProductsTab } from './reports/SalesTabs.tsx';
import { StockTab } from './reports/StockTab.tsx';

export function ReportsScreen() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const today = useStoreToday();
  if (today === null) return <p className="soft centered">Carregando…</p>;
  const state = readReportState(params, today);
  /** Escolher de novo o que já está na tela busca outra vez, sem mais um passo no "voltar". */
  const go = (next: ReportState, replace = reportSearch(next) === reportSearch(state)): void => {
    void navigate(reportSearch(next), { replace });
  };

  /** A moldura é a mesma nas quatro abas; cada uma traz a planilha e o conteúdo. */
  const frame: Frame = (download, content) => (
    <div className="page">
      <div className="page-head">
        <h1>Relatórios</h1>
        {download}
      </div>
      <nav className="tabs" aria-label="Relatórios">
        {REPORT_TABS.map((tab) => (
          <Link
            key={tab}
            to={reportSearch({ ...state, tab })}
            className={tab === state.tab ? 'active' : ''}
            aria-current={tab === state.tab ? 'page' : undefined}
          >
            {REPORT_TAB_LABELS[tab]}
          </Link>
        ))}
      </nav>
      {TABS_WITH_PERIOD.has(state.tab) && (
        <PeriodPicker
          state={state}
          today={today}
          onChange={(next) => {
            go({ ...state, ...next });
          }}
        />
      )}
      {content}
    </div>
  );

  switch (state.tab) {
    case 'lucro':
      return <ProfitTab state={state} frame={frame} />;
    case 'vendas':
      return <SalesTab period={state.period} frame={frame} />;
    case 'mais-vendidos':
      return (
        <TopProductsTab
          period={state.period}
          sort={state.sort}
          onSort={(sort) => {
            go({ ...state, sort }, true);
          }}
          frame={frame}
        />
      );
    case 'estoque':
      return <StockTab frame={frame} />;
  }
}
