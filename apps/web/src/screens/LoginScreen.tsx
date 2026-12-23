// Entrar. Sem nenhum usuário: primeiro acesso (só no PC servidor). Com um usuário só,
// direto o PIN.
import { useEffect, useState, type SyntheticEvent } from 'react';
import { normalizeUserName, USER_NAME_MAX_LENGTH } from '@pdv/domain';
import { ApiError, apiSend, errorText } from '../api/client.ts';
import { enterGoesOn, enterStops } from '../components/enter-stops.ts';
import { ErrorMessage, OkMessage } from '../components/Message.tsx';
import { PinInput } from '../components/PinInput.tsx';
import { useScanner } from '../components/scanner-context.ts';
import { goToNamedField } from '../components/select-on-focus.ts';
import { useLoginUsers } from '../components/useLoginUsers.ts';
import { UserPicker } from '../components/UserPicker.tsx';
import { newPinProblem } from '../logic/pin-entry.ts';
import { greeting } from '../logic/text.ts';
import { useSession } from '../session/SessionContext.tsx';

/** De quanto em quanto tempo o caixa vê se o primeiro acesso já foi feito no servidor. */
const SETUP_CHECK_MS = 3000;

function SetupForm() {
  const { refresh } = useSession();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [repeat, setRepeat] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    if (normalizeUserName(name) === null) {
      setMessage('Escreva o nome.');
      goToNamedField('name');
      return;
    }
    const problem = newPinProblem(pin, repeat);
    setMessage(problem);
    if (problem !== null) {
      goToNamedField('pin');
      return;
    }
    setBusy(true);
    apiSend('POST', '/api/setup', { name, pin })
      .then(() => refresh())
      .catch((error: unknown) => {
        // Alguém fez antes, em outra janela: esta ficava presa no formulário.
        if (error instanceof ApiError && error.code === 'SETUP_DONE') return refresh();
        throw error;
      })
      .catch((error: unknown) => {
        setMessage(errorText(error, 'Não deu para criar. Tente de novo.'));
        setBusy(false);
      });
  };

  return (
    <form className="card form" onSubmit={submit} onKeyDown={enterGoesOn}>
      <h1>Vamos começar</h1>
      <p>Escolha o nome e o PIN que a loja vai usar para entrar no sistema.</p>
      <label>
        Nome
        <input
          {...enterStops}
          data-field="name"
          value={name}
          maxLength={USER_NAME_MAX_LENGTH}
          autoFocus
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </label>
      <PinInput label="PIN de 4 números" name="pin" value={pin} onChange={setPin} />
      <PinInput label="Repita o PIN" name="repeat" value={repeat} onChange={setRepeat} />
      <ErrorMessage text={message} />
      <button type="submit" className="primary big" disabled={busy}>
        Começar a usar
      </button>
    </form>
  );
}

/** No caixa: sai sozinha quando o primeiro acesso é feito no servidor. */
function SetupElsewhere() {
  const { refresh } = useSession();
  useEffect(() => {
    const timer = window.setInterval(() => {
      refresh(true).catch(() => undefined);
    }, SETUP_CHECK_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [refresh]);
  return (
    <div className="card stack">
      <h1>Falta o primeiro acesso</h1>
      <p>
        Ele é feito no computador do servidor, em <strong>http://localhost:8470</strong>. Depois,
        esta tela segue sozinha.
      </p>
    </div>
  );
}

/** Por que a tela do PIN apareceu no meio do trabalho. */
function expiredText(waiting: boolean, lostSave: boolean): string | null {
  if (waiting) {
    return lostSave
      ? 'A sessão terminou antes de salvar. Entre e salve de novo: a tela está como você deixou.'
      : 'A sessão terminou. Entre, e a tela volta como você deixou.';
  }
  return lostSave
    ? 'A sessão terminou, e o que você estava salvando não foi salvo. Entre e faça de novo.'
    : null;
}

function PinScreen() {
  const { held, lostSave, entryNotice } = useSession();
  const list = useLoginUsers();
  const waiting = held !== null;
  return (
    <main className={waiting ? 'login waiting' : 'login'}>
      <div className="login-box">
        <h1>{greeting(new Date())}!</h1>
        <OkMessage text={entryNotice ?? expiredText(waiting, lostSave)} />
        {list.users !== null && (
          <p>{list.users.length > 1 ? 'Quem está usando?' : 'Digite o PIN para entrar.'}</p>
        )}
        <UserPicker list={list} />
      </div>
    </main>
  );
}

export function LoginScreen() {
  const { info } = useSession();
  // A leitura do leitor não vai para a tela que espera atrás do PIN.
  useScanner(() => undefined);
  if (info?.setup.needed === true) {
    return (
      <main className="login">{info.setup.allowedHere ? <SetupForm /> : <SetupElsewhere />}</main>
    );
  }
  return <PinScreen />;
}
