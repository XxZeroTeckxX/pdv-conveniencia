// Teclado numérico na tela para o PIN de 4 dígitos. Também aceita o teclado do PC (números,
// Backspace e Esc), menos quando o cursor está num campo de texto. Ao completar 4 dígitos,
// entrega o PIN e limpa. O teclado numérico vale também com o Num Lock desligado: sem isso, nada
// acontecia, e nada dizia por quê. O que é do leitor ou sobra da digitação anterior não
// conta (`PinTyping`); tecla segurada também não.
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { PIN_LENGTH } from '@pdv/domain';
import { isPinComplete, PinTyping, pressPinKey } from '../logic/pin-entry.ts';

interface PinPadProps {
  onComplete: (pin: string) => void;
  disabled?: boolean;
  label?: string;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Escape', '0', 'Backspace'] as const;
const KEY_TEXT: Partial<Record<(typeof KEYS)[number], string>> = {
  Escape: 'Limpar',
  Backspace: '⌫',
};

/** O número ou a tecla de apagar; `null` se não é com o PIN. */
function pinKeyOf(event: KeyboardEvent): string | null {
  if (/^\d$/.test(event.key) || event.key === 'Backspace') return event.key;
  return /^Numpad(\d)$/.exec(event.code)?.[1] ?? null;
}

function isTypingField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

export function PinPad({ onComplete, disabled = false, label = 'PIN' }: PinPadProps) {
  const [pin, setPin] = useState('');
  // Cópia síncrona do PIN: o teclado do PC e os botões leem sempre o valor atual.
  const pinRef = useRef('');
  const [typing] = useState(() => new PinTyping());
  /** O 4º número já foi digitado e espera para ver se era o leitor. */
  const waiting = useRef<number | null>(null);

  const show = (next: string): void => {
    pinRef.current = next;
    setPin(next);
  };

  const stopWaiting = (): void => {
    if (waiting.current !== null) window.clearTimeout(waiting.current);
    waiting.current = null;
  };

  const clear = (): void => {
    stopWaiting();
    typing.restart();
    show('');
  };

  const deliver = (): void => {
    const typed = pinRef.current;
    stopWaiting();
    typing.finish();
    show('');
    onComplete(typed);
  };

  /** Clique num botão do teclado da tela. */
  const press = (key: (typeof KEYS)[number], at: number): void => {
    if (key === 'Escape') {
      clear();
      return;
    }
    if (typing.push(at, waiting.current !== null) !== 'use') return;
    const next = pressPinKey(pinRef.current, key);
    show(next);
    if (isPinComplete(next)) deliver();
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey || isTypingField(event.target)) return;
    if (event.key === 'Escape') {
      clear(); // sem impedir a tecla: na troca de usuário, o Esc fecha a janela
      return;
    }
    const key = pinKeyOf(event);
    if (key === null) return;
    event.preventDefault();
    if (event.repeat) return;
    const counts = typing.push(event.timeStamp, waiting.current !== null);
    if (counts === 'scan') {
      stopWaiting();
      show('');
    }
    if (counts !== 'use' || disabled) return;
    const next = pressPinKey(pinRef.current, key);
    show(next);
    if (isPinComplete(next)) waiting.current = window.setTimeout(deliver, typing.waitMs);
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      onKey(event);
    };
    window.addEventListener('keydown', listener);
    return () => {
      window.removeEventListener('keydown', listener);
      if (waiting.current !== null) window.clearTimeout(waiting.current);
    };
  }, []);

  return (
    <div className="pinpad" aria-label={label}>
      <div
        className="pinpad-dots"
        aria-live="polite"
        aria-label={`${String(pin.length)} de ${String(PIN_LENGTH)} dígitos`}
      >
        {Array.from({ length: PIN_LENGTH }, (_, index) => (
          <span key={index} className={index < pin.length ? 'dot filled' : 'dot'} />
        ))}
      </div>
      <div className="pinpad-keys">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            className={key.length > 1 ? 'pinpad-key secondary' : 'pinpad-key'}
            disabled={disabled}
            onClick={(event) => {
              press(key, event.timeStamp);
            }}
          >
            {KEY_TEXT[key] ?? key}
          </button>
        ))}
      </div>
    </div>
  );
}
