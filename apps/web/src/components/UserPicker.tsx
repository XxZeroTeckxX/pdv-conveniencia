// Escolher o usuário (botões com os nomes) e digitar o PIN. Usado no login e na troca rápida.
// Com um usuário só, ele já vem escolhido e a tela mostra direto o PIN.
import { useCallback, useState } from 'react';
import { errorText } from '../api/client.ts';
import { useSession } from '../session/SessionContext.tsx';
import { ErrorMessage } from './Message.tsx';
import { PinPad } from './PinPad.tsx';
import type { LoginUsers } from './useLoginUsers.ts';

interface UserPickerProps {
  list: LoginUsers;
  /** Chamado depois de entrar com sucesso. */
  onLoggedIn?: () => void;
}

export function UserPicker({ list: { users, error }, onLoggedIn }: UserPickerProps) {
  const { login } = useSession();
  const [chosenId, setChosenId] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selected =
    users?.find((user) => user.id === chosenId) ?? (users?.length === 1 ? users[0] : undefined);
  const selectedId = selected?.id;

  const submit = useCallback(
    (pin: string) => {
      if (selectedId === undefined) return;
      setBusy(true);
      setMessage(null);
      login(selectedId, pin)
        .then(() => {
          onLoggedIn?.();
        })
        .catch((reason: unknown) => {
          setMessage(errorText(reason, 'Não deu para entrar. Tente de novo.'));
        })
        .finally(() => {
          setBusy(false);
        });
    },
    [login, onLoggedIn, selectedId],
  );

  if (users === null) {
    return error === null ? <p className="soft">Carregando…</p> : <ErrorMessage text={error} />;
  }

  return (
    <div className="user-picker">
      {users.length > 1 && (
        <div className="user-buttons" role="list" aria-label="Usuários">
          {users.map((user) => (
            <button
              key={user.id}
              type="button"
              role="listitem"
              className={selectedId === user.id ? 'user-button selected' : 'user-button'}
              onClick={() => {
                // O cursor fica no nome: o Enter depois do PIN clica nele de novo, e apagava a
                // mensagem de PIN errado.
                if (user.id === selectedId) return;
                setChosenId(user.id);
                setMessage(null);
              }}
            >
              {user.name}
            </button>
          ))}
        </div>
      )}
      {selected !== undefined && (
        <div className="pin-area">
          {users.length > 1 && (
            <p>
              PIN de <strong>{selected.name}</strong>
            </p>
          )}
          <PinPad
            key={selected.id}
            onComplete={submit}
            disabled={busy}
            label={`PIN de ${selected.name}`}
          />
        </div>
      )}
      <ErrorMessage text={message} />
    </div>
  );
}
