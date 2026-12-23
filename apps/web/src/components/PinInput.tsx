// Campo de PIN digitado num formulário (trocar, criar): 4 números escondidos. Letra não entra:
// escondida atrás das bolinhas, a pessoa não via por que o PIN não servia.
import { PIN_LENGTH } from '@pdv/domain';
import { enterStops } from './enter-stops.ts';

export function PinInput({
  label,
  name,
  value,
  required = true,
  onChange,
}: {
  label: string;
  /** O nome do campo, para o erro levar o cursor até ele. */
  name: string;
  value: string;
  required?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <input
        {...(required ? enterStops : {})}
        data-field={name}
        type="password"
        className="pin"
        inputMode="numeric"
        maxLength={PIN_LENGTH}
        value={value}
        onChange={(e) => {
          onChange(e.target.value.replace(/\D/g, ''));
        }}
      />
    </label>
  );
}
