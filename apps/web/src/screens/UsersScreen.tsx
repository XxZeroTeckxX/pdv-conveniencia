// Ajustes › Usuários (só o administrador): criar e mudar. Ninguém é apagado; sempre sobra um
// administrador ativo (o servidor confere).
import { useState } from 'react';
import { USER_NAME_MAX_LENGTH, USER_ROLE_LABELS, USER_ROLES, type UserRole } from '@pdv/domain';
import { apiGet, apiSend, errorText } from '../api/client.ts';
import type { UserSummary } from '../api/types.ts';
import { Dialog } from '../components/Dialog.tsx';
import { LoadError, OkMessage } from '../components/Message.tsx';
import { PinInput } from '../components/PinInput.tsx';
import { goToNamedField } from '../components/select-on-focus.ts';
import { useLive } from '../components/useLive.ts';
import { newPinProblem } from '../logic/pin-entry.ts';
import { useCurrentUser, useSession } from '../session/SessionContext.tsx';

function loadUsers(background: boolean): Promise<{ users: UserSummary[] }> {
  return apiGet<{ users: UserSummary[] }>('/api/users', { background });
}

async function saveUser(
  user: UserSummary | null,
  edited: { name: string; role: UserRole; active: boolean },
  pin: string,
): Promise<string> {
  if (user === null) {
    const { name, role } = edited;
    const response = await apiSend<{ user: UserSummary }>('POST', '/api/users', {
      name,
      role,
      pin,
    });
    return `${response.user.name} já pode entrar.`;
  }
  // Só o que mudou aqui: o resto pode ter mudado no outro computador.
  const changes = {
    ...(edited.name === user.name ? {} : { name: edited.name }),
    ...(edited.role === user.role ? {} : { role: edited.role }),
    ...(edited.active === user.active ? {} : { active: edited.active }),
  };
  const changed = Object.keys(changes).length > 0;
  const address = `/api/users/${String(user.id)}`;
  if (changed) await apiSend('PATCH', address, changes);
  if (pin !== '') await apiSend('POST', `${address}/pin`, { pin });
  return changed || pin !== '' ? 'Salvo.' : 'Nada mudou.';
}

function UserDialog({
  user,
  me,
  onDone,
  onClose,
}: {
  /** `null` = usuário novo. */
  user: UserSummary | null;
  me: number;
  onDone: (text: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(user?.name ?? '');
  const [role, setRole] = useState<UserRole>(user?.role ?? 'owner');
  const [active, setActive] = useState(user?.active ?? true);
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (): void => {
    if (busy) return;
    // Mudando alguém, o PIN em branco fica como está.
    const keepPin = user !== null && pin === '' && repeat === '';
    const problem = keepPin ? null : newPinProblem(pin, repeat);
    setError(problem);
    if (problem !== null) {
      goToNamedField('pin');
      return;
    }
    setBusy(true);
    saveUser(user, { name, role, active }, pin)
      .then(onDone)
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui salvar.'));
        setBusy(false);
      });
  };

  return (
    <Dialog
      title={user === null ? 'Novo usuário' : `Mudar ${user.name}`}
      busy={busy}
      error={error}
      actions={
        <button type="submit" className="primary" disabled={busy || name.trim() === ''}>
          Salvar
        </button>
      }
      onClose={onClose}
      onSubmit={submit}
    >
      <label>
        Nome
        <input
          value={name}
          maxLength={USER_NAME_MAX_LENGTH}
          autoFocus
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </label>
      <label>
        Acesso
        <select
          value={role}
          onChange={(e) => {
            setRole(e.target.value as UserRole);
          }}
        >
          {USER_ROLES.map((value) => (
            <option key={value} value={value}>
              {value === 'admin'
                ? `${USER_ROLE_LABELS.admin}: tudo`
                : `${USER_ROLE_LABELS[value]}: tudo, menos backup, usuários e histórico`}
            </option>
          ))}
        </select>
      </label>
      <PinInput
        label={user === null ? 'PIN (4 números)' : 'PIN novo (em branco, continua o mesmo)'}
        name="pin"
        required={user === null}
        value={pin}
        onChange={setPin}
      />
      <PinInput
        label="Repita o PIN"
        name="repeat"
        required={user === null || pin !== ''}
        value={repeat}
        onChange={setRepeat}
      />
      {user !== null && user.id !== me && (
        <label className="inline">
          <input
            type="checkbox"
            checked={!active}
            onChange={(e) => {
              setActive(!e.target.checked);
            }}
          />
          Não entra mais no sistema
        </label>
      )}
    </Dialog>
  );
}

export function UsersScreen() {
  const me = useCurrentUser();
  const { refresh } = useSession();
  const { data, error, reload } = useLive(loadUsers, 'Não consegui carregar os usuários.');
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserSummary | 'new' | null>(null);

  const close = (text: string | null): void => {
    setEditing(null);
    setNotice(text);
    reload();
    // Criar ou tirar alguém muda o usuário único: as telas acompanham.
    refresh().catch(() => undefined);
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2>Usuários</h2>
        <button
          type="button"
          onClick={() => {
            setEditing('new');
          }}
        >
          Novo usuário
        </button>
      </div>
      <p className="soft">
        Com um usuário só, o sistema pede direto o PIN. Com mais de um, cada venda mostra quem fez.
      </p>
      <OkMessage text={notice} />
      <LoadError text={error} onRetry={reload} />
      {data !== null && (
        <table className="table">
          <tbody>
            {data.users.map((user) => (
              <tr key={user.id} className={user.active ? '' : 'inactive'}>
                <td>
                  <strong>{user.name}</strong>
                  <small>
                    {USER_ROLE_LABELS[user.role]}
                    {user.id === me.id && ' · você'}
                    {!user.active && ' · não entra mais'}
                  </small>
                </td>
                <td className="row-actions">
                  <button
                    type="button"
                    aria-label={`Mudar ${user.name}`}
                    onClick={() => {
                      setEditing(user);
                    }}
                  >
                    Mudar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing !== null && (
        <UserDialog
          user={editing === 'new' ? null : editing}
          me={me.id}
          onDone={close}
          onClose={() => {
            close(null);
          }}
        />
      )}
    </section>
  );
}
