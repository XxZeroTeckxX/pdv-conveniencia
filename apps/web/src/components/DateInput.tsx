// Campo de data. Aceita também 30/06/27, 30.06.2027 e 300627; ao sair do campo, mostra a data
// inteira, para a pessoa conferir o que o sistema entendeu.
import type { ComponentProps } from 'react';
import { formatDate, parseDate } from '@pdv/domain';

export function DateInput({
  value,
  onChange,
  parse = parseDate,
  ...rest
}: Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'onBlur'> & {
  value: string;
  onChange: (text: string) => void;
  /** Como a tela lê o que foi digitado (a procura aceita sem o ano). */
  parse?: (text: string) => string | null;
}) {
  return (
    <input
      inputMode="numeric"
      placeholder="dd/mm/aaaa"
      {...rest}
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      onBlur={() => {
        const date = parse(value);
        if (date !== null && formatDate(date) !== value) onChange(formatDate(date));
      }}
    />
  );
}
