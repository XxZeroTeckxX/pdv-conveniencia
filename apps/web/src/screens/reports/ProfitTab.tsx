// Aba Lucro: a conta em barras (vendas menos custo, taxas e perdas),
// quanto sobrou e de onde veio: forma de pagamento, categoria e combos. A conta inteira fica
// recolhida; a planilha traz tudo.
import { useState } from 'react';
import { PAYMENT_METHOD_LABELS, reportFileName } from '@pdv/domain';
import type { ProfitReport } from '../../api/types.ts';
import {
  averageText,
  profitBars,
  profitCsv,
  profitLines,
  profitNotes,
  profitShare,
  profitTitle,
  soldProfitText,
  type PeriodState,
} from '../../logic/reports.ts';
import { amount, count } from '../../logic/text.ts';
import { BigPrice } from '../cash/CashParts.tsx';
import {
  categoryLabel,
  DownloadButton,
  LoadState,
  Money,
  useReport,
  type Frame,
} from './common.tsx';

function Bars({ report }: { report: ProfitReport }) {
  return (
    <section className="card waterfall" aria-label="A conta do lucro">
      {profitBars(report.totals).map((bar) => (
        <div key={bar.label} className={bar.kind}>
          <span>{bar.label}</span>
          <i style={{ width: `${String(bar.width)}%` }} />
          <strong className={bar.kind === 'result' && bar.cents < 0 ? 'negative' : ''}>
            {amount(bar.cents)}
          </strong>
        </div>
      ))}
    </section>
  );
}

function Result({ report, state }: { report: ProfitReport; state: PeriodState }) {
  const { totals } = report;
  const title = profitTitle(totals.resultCents, state);
  const share = profitShare(totals);
  const average = averageText(totals);
  return (
    <section className="tag stack" aria-label={title}>
      <div>
        <p>{title}</p>
        <BigPrice cents={Math.abs(totals.resultCents)} medium />
      </div>
      {share !== null && <p>{share}</p>}
      {average !== null && <p>{average}</p>}
    </section>
  );
}

function Methods({ report }: { report: ProfitReport }) {
  const methods = [...report.byMethod].sort((a, b) => b.revenueCents - a.revenueCents);
  return (
    <section className="card">
      <h2>Como os clientes pagaram</h2>
      {methods.map((row) => (
        <div key={row.method} className="kv">
          <span>
            {PAYMENT_METHOD_LABELS[row.method]}
            {row.feesCents > 0 && <small>{amount(row.feesCents)} de taxa</small>}
          </span>
          <strong>
            <Money cents={row.revenueCents} />
          </strong>
        </div>
      ))}
    </section>
  );
}

function Categories({ report }: { report: ProfitReport }) {
  return (
    <section className="card">
      <h2>Lucro por categoria</h2>
      <table className="table compact">
        <thead>
          <tr>
            <th>Categoria</th>
            <th className="money">Vendas</th>
            <th className="money">Lucro</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {report.byCategory.map((row) => (
            <tr key={row.categoryId ?? 'sem'}>
              <td>
                {categoryLabel(row.name)}
                {row.lossCents > 0 && <small>{amount(row.lossCents)} em perdas</small>}
              </td>
              <td className="money">
                <Money cents={row.revenueCents} />
              </td>
              <td className="money">
                <Money cents={row.profitCents} />
              </td>
              <td className="money soft">{soldProfitText(row)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="soft">
        {report.totals.settlementCents === 0
          ? 'Antes das taxas do cartão e das perdas.'
          : 'Antes das taxas do cartão, das perdas e do acerto de vendas sem estoque.'}
      </p>
    </section>
  );
}

function FullAccount({
  report,
  open,
  onToggle,
}: {
  report: ProfitReport;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  return (
    <details
      className="card"
      open={open}
      onToggle={(event) => {
        onToggle(event.currentTarget.open);
      }}
    >
      <summary>Ver a conta inteira</summary>
      {profitLines(report.totals, report).map((line) => (
        <div key={line.label} className={line.kind === 'item' ? 'kv' : 'kv strong'}>
          <span>
            {line.label}
            {line.hint !== undefined && <small>{line.hint}</small>}
          </span>
          <strong>
            <Money cents={line.cents === 0 ? 0 : line.cents} />
          </strong>
        </div>
      ))}
    </details>
  );
}

export function ProfitTab({ state, frame }: { state: PeriodState; frame: Frame }) {
  const { from, to } = state.period;
  const loaded = useReport<ProfitReport>(`/api/reports/profit?from=${from}&to=${to}`);
  // Aberta, continua aberta ao trocar de período: é comparando que ela serve.
  const [full, setFull] = useState(false);
  const report = loaded.data;
  if (report === null) return frame(null, <LoadState loaded={loaded} />);
  return frame(
    <DownloadButton
      fileName={reportFileName('lucro', report.period)}
      build={() => profitCsv(report)}
    />,
    <>
      <div className="cols">
        <Bars report={report} />
        <Result report={report} state={state} />
      </div>
      {profitNotes(report).map(({ text, warning }) => (
        <p key={text} className={warning ? 'field-warning' : 'soft'}>
          {text}
        </p>
      ))}
      {(report.byMethod.length > 0 || report.byCategory.length > 0) && (
        <div className="cols">
          {report.byCategory.length > 0 && <Categories report={report} />}
          <div className="stack">
            {report.byMethod.length > 0 && <Methods report={report} />}
            {report.byPromotion.length > 0 && (
              <section className="card">
                <h2>Combos</h2>
                {report.byPromotion.map((row) => (
                  <div key={row.promotionId} className="kv">
                    <span>
                      {row.name}
                      <small>desconto de {amount(row.discountCents)}</small>
                    </span>
                    <strong>{count(row.times, 'vez', 'vezes')}</strong>
                  </div>
                ))}
              </section>
            )}
          </div>
        </div>
      )}
      <FullAccount report={report} open={full} onToggle={setFull} />
    </>,
  );
}
