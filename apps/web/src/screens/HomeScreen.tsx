// Início: o vendido do dia, o caminho para vender e o que pede ação no estoque.
import { useState } from 'react';
import { Link } from 'react-router';
import { apiGet } from '../api/client.ts';
import type { AlertCounts, CashCurrent, CashReport, StockAlert, StockItem } from '../api/types.ts';
import { useStoreToday } from '../components/cash-status.ts';
import { LoadError } from '../components/Message.tsx';
import { useLive } from '../components/useLive.ts';
import { useRefresh } from '../components/useRefresh.ts';
import { alertDetail, alertTitle, STOCK_ALERTS } from '../logic/stock-alerts.ts';
import { count, greeting, longDay, shortDay, timeOf } from '../logic/text.ts';
import { useCurrentUser, useSingleUser } from '../session/SessionContext.tsx';
import { BigPrice, soldCents } from './cash/CashParts.tsx';

interface CashToday {
  current: CashCurrent;
  /** O caixa aberto, ou o do dia que acabou de fechar. */
  report: CashReport | null;
}

async function loadCash(background: boolean): Promise<CashToday> {
  const current = await apiGet<CashCurrent>('/api/cash/current', { background });
  if (current.open !== null) return { current, report: current.open };
  // O de hoje fica à vista até o dia da tela virar, mesmo sem poder mais ser reaberto.
  const id = current.todayId ?? current.reopenable?.id ?? null;
  if (id === null) return { current, report: null };
  const { report } = await apiGet<{ report: CashReport }>(`/api/cash/sessions/${String(id)}`, {
    background,
  });
  return { current, report };
}

/** Bloco amarelo: o vendido do caixa de agora e o botão do próximo passo. */
function CashHero({ cash, today }: { cash: CashToday; today: string }) {
  const { current, report } = cash;
  const open = current.open !== null;
  // Enquanto der para reabrir a noite, abrir o dia seguinte não é o próximo passo.
  const canOpen = current.opening?.blocked === null && current.reopenable === null;
  const action = open ? (
    <Link className="button primary big" to="/venda">
      Vender
    </Link>
  ) : (
    <Link className="button primary big" to="/caixa">
      {canOpen ? 'Abrir o caixa' : 'Ver o caixa'}
    </Link>
  );
  if (report === null) {
    return (
      <section className="tag hero" aria-label="Caixa">
        <div>
          <p className="price medium">Caixa fechado</p>
          <p className="soft">Abra o caixa para começar a vender.</p>
        </div>
        {action}
      </section>
    );
  }
  const { session, summary } = report;
  const label =
    session.businessDate === today
      ? 'Vendido hoje'
      : `Vendido em ${shortDay(session.businessDate).toLowerCase()}`;
  return (
    <section className="tag hero" aria-label={label}>
      <div>
        <p>{label}</p>
        <BigPrice cents={soldCents(summary)} />
        <p className="soft sold-note">
          {count(summary.salesCount, 'venda', 'vendas')} ·{' '}
          {session.closing === null
            ? `caixa aberto desde ${timeOf(session.openedAt)}`
            : `caixa fechado às ${timeOf(session.closing.closedAt)}`}
        </p>
      </div>
      {action}
    </section>
  );
}

interface AlertGroup {
  alert: StockAlert;
  total: number;
  items: StockItem[];
}

async function loadAlerts(background: boolean): Promise<AlertGroup[]> {
  const options = { background };
  const { counts } = await apiGet<{ counts: AlertCounts }>('/api/stock/alerts', options);
  return Promise.all(
    STOCK_ALERTS.filter((alert) => counts[alert] > 0).map(async (alert) => {
      const url = `/api/stock?alert=${alert}&limit=2`;
      const page = await apiGet<{ items: StockItem[] }>(url, options);
      return { alert, total: counts[alert], items: page.items };
    }),
  );
}

/** O que pede ação no estoque: quantos produtos, quais e o atalho para resolver. */
function ToDo({ groups }: { groups: readonly AlertGroup[] }) {
  return (
    <section className="card" aria-labelledby="todo-title">
      <h2 id="todo-title">Para resolver</h2>
      {groups.length === 0 ? (
        <p className="soft">Tudo em dia: nada vencido nem acabando.</p>
      ) : (
        <ul className="todo">
          {groups.map(({ alert, total, items }) => {
            const only = total === 1 ? items[0] : undefined;
            return (
              <li key={alert}>
                <strong
                  className={`count ${alert === 'expired' || alert === 'negative' ? 'red' : 'orange'}`}
                >
                  {total}
                </strong>
                <span>
                  <strong>{alertTitle(alert, total)}</strong>
                  <small>{alertDetail(alert, items, total)}</small>
                </span>
                <Link
                  className="button"
                  aria-label={`Ver: ${alertTitle(alert, total)}`}
                  to={
                    only === undefined
                      ? `/produtos?ver=${alert}`
                      : `/produtos/${String(only.productId)}`
                  }
                >
                  Ver
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function HomeScreen() {
  const user = useCurrentUser();
  const singleUser = useSingleUser();
  const today = useStoreToday();
  const cash = useLive(loadCash, 'Não consegui carregar o caixa.');
  const alerts = useLive(loadAlerts, 'Não consegui carregar os avisos do estoque.');
  const [now, setNow] = useState(() => new Date());
  useRefresh(() => {
    setNow(new Date());
  });
  const error = cash.error ?? alerts.error;

  return (
    <div className="page">
      <div>
        <h1>
          {greeting(now)}
          {singleUser ? '!' : `, ${user.name}!`}
        </h1>
        {today !== null && <p className="soft">{longDay(today)}</p>}
      </div>
      <LoadError
        text={error}
        onRetry={() => {
          cash.reload();
          alerts.reload();
        }}
      />
      {cash.data === null && error === null && <p className="soft">Carregando…</p>}
      {cash.data !== null && today !== null && <CashHero cash={cash.data} today={today} />}
      {alerts.data !== null && <ToDo groups={alerts.data} />}
    </div>
  );
}
