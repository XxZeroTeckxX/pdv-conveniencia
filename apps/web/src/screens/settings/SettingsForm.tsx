// Peças dos formulários de Ajustes: o cartão com o botão Salvar e o campo de número no meio
// da frase ("Avisar 7 dias antes").
import type { ReactNode } from 'react';
import { ErrorMessage, LoadError, OkMessage } from '../../components/Message.tsx';
import { selectOnFocus } from '../../components/select-on-focus.ts';
import type { SettingsForm } from './useSettingsForm.ts';

export function SettingsCard<Form>({
  settings,
  children,
}: {
  settings: SettingsForm<Form>;
  children: (form: Form) => ReactNode;
}) {
  const { form } = settings;
  if (form === null) {
    return settings.loadError === null ? (
      <p className="soft">Carregando…</p>
    ) : (
      <LoadError text={settings.loadError} onRetry={settings.reload} />
    );
  }
  return (
    <form
      className="card form"
      onSubmit={(event) => {
        event.preventDefault();
        settings.save();
      }}
    >
      {children(form)}
      <OkMessage text={settings.notice} />
      <ErrorMessage text={settings.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={settings.busy}>
          {settings.busy ? 'Salvando…' : 'Salvar'}
        </button>
      </div>
    </form>
  );
}

/**
 * "Avisar [7] dias antes de vencer". Texto, e não `type="number"`: nele a roda do mouse mudava o
 * número sem ninguém ver, e "7.5" virava 5.
 */
export function NumberInText({
  before,
  after,
  value,
  onChange,
}: {
  before: string;
  after: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="inline">
      {before}
      <input
        className="short"
        inputMode="numeric"
        maxLength={6}
        value={value}
        {...selectOnFocus}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      {after}
    </label>
  );
}
