// Ajustes › Histórico (só o administrador, só leitura): o que foi feito, quando e, com mais
// de um usuário, por quem. Cada linha leva ao que foi mexido.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { apiGet } from '../api/client.ts';
import type { AuditEntry, AuditResponse, Category, UserSummary } from '../api/types.ts';
import { ErrorMessage } from '../components/Message.tsx';
import { MoreButton } from '../components/MoreButton.tsx';
import { usePagedList, type ListPage } from '../components/usePagedList.ts';
import { byDay, historyText, type HistoryNames } from '../logic/history.ts';
import { shortDay, timeOf } from '../logic/text.ts';
import { useCurrentUser, useSingleUser } from '../session/SessionContext.tsx';

const PAGE = 100;
const FAILURE = 'Não consegui carregar o histórico.';
const idOf = (entry: AuditEntry): number => entry.id;

function Line({
  entry,
  names,
  showWho,
}: {
  entry: AuditEntry;
  names: HistoryNames;
  showWho: boolean;
}) {
  const { what, details, link } = historyText(entry, names);
  const small = [...details, ...(showWho ? [`por ${entry.actor}`] : [])].join(' · ');
  return (
    <tr
      className={link === null ? '' : 'opens'}
      title={entry.ip === null ? undefined : `Computador ${entry.ip}`}
    >
      <td className="soft nowrap">{timeOf(entry.at)}</td>
      <td>
        {link === null ? (
          what
        ) : (
          <Link className="row-link" to={link}>
            {what}
          </Link>
        )}
        {small !== '' && <small>{small}</small>}
      </td>
    </tr>
  );
}

export function AuditScreen() {
  const me = useCurrentUser();
  const singleUser = useSingleUser();
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [userId, setUserId] = useState('');
  useEffect(() => {
    apiGet<{ users: UserSummary[] }>('/api/users')
      .then((response) => {
        setUsers(response.users);
      })
      .catch(() => undefined);
    apiGet<{ categories: Category[] }>('/api/categories')
      .then((response) => {
        setCategories(response.categories);
      })
      .catch(() => undefined);
  }, []);

  const fetchPage = useCallback(
    async (cursor: number | null): Promise<ListPage<AuditEntry>> => {
      const params = new URLSearchParams({ limit: String(PAGE) });
      if (userId !== '') params.set('userId', userId);
      if (cursor !== null) params.set('beforeId', String(cursor));
      const page = await apiGet<AuditResponse>(`/api/audit?${params.toString()}`);
      return { items: page.entries, next: page.nextBeforeId };
    },
    [userId],
  );
  const { items: entries, more, error } = usePagedList('historico', fetchPage, idOf, FAILURE);

  const names: HistoryNames = {
    user: (id) => users.find((user) => user.id === id)?.name ?? null,
    category: (id) => categories.find((category) => category.id === id)?.name ?? null,
  };
  // Um usuário só não precisa do nome em cada linha; o que outro fez antes continua com nome.
  const showWho = (entry: AuditEntry): boolean => !singleUser || entry.actor !== me.name;

  return (
    <section className="card stack">
      <div className="card-header">
        <h2>Histórico</h2>
        {users.length > 1 && (
          <select
            aria-label="De quem"
            value={userId}
            onChange={(e) => {
              setUserId(e.target.value);
            }}
          >
            <option value="">De todos</option>
            {users.map((user) => (
              <option key={user.id} value={String(user.id)}>
                {user.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <ErrorMessage text={error} />
      {entries?.length === 0 && <p className="soft">Nada ainda.</p>}
      {entries !== null &&
        byDay(entries).map(({ day, entries: list }) => (
          <div key={day}>
            <h3>{shortDay(day)}</h3>
            <table className="table compact">
              <tbody>
                {list.map((entry) => (
                  <Line key={entry.id} entry={entry} names={names} showWho={showWho(entry)} />
                ))}
              </tbody>
            </table>
          </div>
        ))}
      <MoreButton onMore={more} />
    </section>
  );
}
