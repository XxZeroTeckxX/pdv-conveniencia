// Período das telas com relatório: os prontos (hoje, este mês…) e, se precisar, as datas. É pela
// data do caixa e fica no endereço: voltar e recarregar não o perdem.
import { useState, type SyntheticEvent } from 'react';
import {
  formatDate,
  presetPeriod,
  REPORT_PRESET_LABELS,
  REPORT_PRESETS,
  type ReportPeriod,
} from '@pdv/domain';
import { customPeriod, periodText, type PeriodState } from '../logic/reports.ts';
import { parseEndDate, parsePastDate } from '../logic/typed-date.ts';
import { DateInput } from './DateInput.tsx';
import { ErrorMessage } from './Message.tsx';
import { selectOnFocus } from './select-on-focus.ts';

/** A escolha mudou, ou só o dia virou com "Hoje" aberto? */
function sameChoice(a: PeriodState, b: PeriodState): boolean {
  if (a.preset !== null) return a.preset === b.preset;
  return b.preset === null && a.period.from === b.period.from && a.period.to === b.period.to;
}

export function PeriodPicker({
  state,
  today,
  onChange,
}: {
  state: PeriodState;
  today: string;
  onChange: (next: PeriodState) => void;
}) {
  const [shown, setShown] = useState(state);
  const [custom, setCustom] = useState(state.preset === null);
  const [from, setFrom] = useState(() => formatDate(state.period.from));
  const [to, setTo] = useState(() => formatDate(state.period.to));
  const [error, setError] = useState<string | null>(null);

  const fill = (period: ReportPeriod): void => {
    setFrom(formatDate(period.from));
    setTo(formatDate(period.to));
    setError(null);
  };
  // O período mudou fora daqui (voltar do navegador): os campos acompanham. A peça não recomeça
  // do zero: o cursor continua onde estava.
  if (!sameChoice(shown, state)) {
    setShown(state);
    setCustom(state.preset === null);
    fill(state.period);
  }

  const submit = (event: SyntheticEvent): void => {
    event.preventDefault();
    const result = customPeriod(from, to, today);
    setError(result.ok ? null : result.error);
    if (result.ok) onChange({ period: result.period, preset: null });
  };
  const parseFrom = (text: string): string | null => parsePastDate(text, today);
  const parseTo = (text: string): string | null => parseEndDate(text, parseFrom(from), today);
  // Data digitada e ainda não vista: os números da tela são de outro período.
  const pending = parseFrom(from) !== state.period.from || parseTo(to) !== state.period.to;

  return (
    <div className="stack">
      <div className="chips" role="group" aria-label="Período">
        {REPORT_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={!custom && preset === state.preset}
            onClick={() => {
              setCustom(false);
              // O erro das datas ficava em cima do período certo.
              setError(null);
              onChange({ period: presetPeriod(preset, today), preset });
            }}
          >
            {REPORT_PRESET_LABELS[preset]}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={custom}
          onClick={() => {
            if (custom) return;
            setCustom(true);
            fill(state.period);
          }}
        >
          Escolher datas
        </button>
      </div>
      {custom && (
        <form className="row" onSubmit={submit}>
          <label className="inline">
            De
            <DateInput
              {...selectOnFocus}
              className="date-input"
              value={from}
              parse={parseFrom}
              onChange={(text) => {
                setFrom(text);
                setError(null);
              }}
            />
          </label>
          <label className="inline">
            até
            <DateInput
              {...selectOnFocus}
              className="date-input"
              value={to}
              parse={parseTo}
              onChange={(text) => {
                setTo(text);
                setError(null);
              }}
            />
          </label>
          <button type="submit" className="primary">
            Ver
          </button>
          {pending && <span className="soft">Mostrando {periodText(state.period)}</span>}
        </form>
      )}
      <ErrorMessage text={error} />
    </div>
  );
}
