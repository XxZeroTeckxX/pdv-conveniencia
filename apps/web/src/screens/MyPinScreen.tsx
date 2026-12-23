// Ajustes › Trocar PIN: cada um troca o próprio, informando o atual.
import { useState } from 'react';
import { apiSend, errorText } from '../api/client.ts';
import { enterGoesOn } from '../components/enter-stops.ts';
import { ErrorMessage, OkMessage } from '../components/Message.tsx';
import { PinInput } from '../components/PinInput.tsx';
import { goToNamedField } from '../components/select-on-focus.ts';
import { newPinProblem } from '../logic/pin-entry.ts';

export function MyPinScreen() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** "PIN trocado." não fica na tela enquanto se digita outro. */
  const typing =
    (set: (pin: string) => void) =>
    (pin: string): void => {
      setNotice(null);
      set(pin);
    };

  const submit = (): void => {
    if (current.trim() === '') {
      setError('Digite o PIN atual.');
      goToNamedField('current');
      return;
    }
    const problem = newPinProblem(next, repeat);
    setError(problem);
    if (problem !== null) {
      goToNamedField('pin');
      return;
    }
    setBusy(true);
    apiSend('POST', '/api/me/pin', { currentPin: current, newPin: next })
      .then(() => {
        setNotice('PIN trocado. No outro computador, entre de novo com o PIN novo.');
        setCurrent('');
        setNext('');
        setRepeat('');
      })
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui trocar o PIN.'));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <form
      className="card form"
      onKeyDown={enterGoesOn}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <h2>Trocar PIN</h2>
      <PinInput label="PIN atual" name="current" value={current} onChange={typing(setCurrent)} />
      <PinInput label="PIN novo (4 números)" name="pin" value={next} onChange={typing(setNext)} />
      <PinInput
        label="Repita o PIN novo"
        name="repeat"
        value={repeat}
        onChange={typing(setRepeat)}
      />
      <OkMessage text={notice} />
      <ErrorMessage text={error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={busy}>
          Trocar PIN
        </button>
      </div>
    </form>
  );
}
