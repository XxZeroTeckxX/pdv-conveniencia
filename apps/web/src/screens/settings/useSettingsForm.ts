// Um formulário de Ajustes (Loja, Taxas, os horários das cópias): carrega, guarda o que a pessoa
// digita e grava só o que mudou. Se outro computador salvou enquanto a tela estava
// aberta, junta as duas mudanças e grava de novo.
import { useState } from 'react';
import type { SettingKey, Settings } from '@pdv/domain';
import { ApiError, apiGet, apiSend, errorText } from '../../api/client.ts';
import type { SettingsResponse } from '../../api/types.ts';
import { useUnsavedWork } from '../../components/unsaved-work.ts';
import { useLive } from '../../components/useLive.ts';
import { clashText, savedText } from '../../logic/form-merge.ts';
import {
  changedSettings,
  mergeSettings,
  settingsProblem,
  type SettingsFields,
} from '../../logic/settings-form.ts';

export interface SettingsForm<Form> {
  /** Os campos; `null` enquanto não carregou. */
  form: Form | null;
  loadError: string | null;
  reload: () => void;
  change: (changes: Partial<Form>) => void;
  save: () => void;
  notice: string | null;
  error: string | null;
  busy: boolean;
}

interface Draft<Form> {
  /** Os ajustes como estavam ao abrir ou ao salvar: o que difere deles falta salvar. */
  opened: SettingsResponse;
  form: Form;
}

function loadSettings(background: boolean): Promise<SettingsResponse> {
  return apiGet<SettingsResponse>('/api/settings', { background });
}

/** Os ajustes gravados agora, se a recusa foi por terem mudado em outro computador. */
function settingsNow(reason: unknown): Settings | null {
  if (!(reason instanceof ApiError) || reason.code !== 'SETTINGS_CHANGED') return null;
  return (reason.details?.settings as Settings | undefined) ?? null;
}

export function useSettingsForm<Form extends object>({
  read,
  parse,
}: SettingsFields<Form>): SettingsForm<Form> {
  const live = useLive(loadSettings, 'Não consegui carregar os ajustes.');
  const [seen, setSeen] = useState<SettingsResponse | null>(null);
  const [draft, setDraft] = useState<Draft<Form> | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const edited = ({ opened, form }: Draft<Form>): Settings => ({
    ...opened.settings,
    ...parse(form, opened.settings),
  });
  const pending = (from: Draft<Form>): Partial<Settings> =>
    changedSettings(from.opened.settings, edited(from), from.opened.editable);
  const dirty = draft !== null && Object.keys(pending(draft)).length > 0;
  useUnsavedWork(dirty);

  const show = (opened: SettingsResponse): void => {
    setDraft({ opened, form: read(opened.settings) });
  };
  if (live.data !== null && live.data !== seen) {
    setSeen(live.data);
    // Atualizar sozinha não mexe no que a pessoa está digitando; isso se junta ao salvar.
    if (!dirty && !busy) show(live.data);
  }

  const send = async (start: Draft<Form>): Promise<void> => {
    let { opened } = start;
    let mine = edited(start);
    const taken: string[] = [];
    for (;;) {
      const changes = changedSettings(opened.settings, mine, opened.editable);
      const keys = Object.keys(changes) as SettingKey[];
      if (keys.length === 0) {
        show(opened);
        setNotice(taken.length === 0 ? 'Nada mudou.' : savedText(taken));
        return;
      }
      const from = Object.fromEntries(keys.map((key) => [key, opened.settings[key]]));
      try {
        const saved = await apiSend<SettingsResponse>('PATCH', '/api/settings', { changes, from });
        // O que foi digitado enquanto gravava continua na tela, por salvar.
        setDraft((now) =>
          now === null || now.form === start.form
            ? { opened: saved, form: read(saved.settings) }
            : { opened: taken.length === 0 ? saved : now.opened, form: now.form },
        );
        setNotice(savedText(taken));
        live.reload();
        return;
      } catch (reason) {
        const current = settingsNow(reason);
        if (current === null) throw reason;
        const merge = mergeSettings(opened.settings, mine, current);
        opened = { ...opened, settings: current };
        mine = merge.settings;
        taken.push(...merge.taken);
        if (merge.clashes.length > 0) {
          setDraft({ opened, form: read(mine) });
          setError(clashText('isto', merge.clashes));
          return;
        }
      }
    }
  };

  const save = (): void => {
    if (draft === null || busy) return;
    const problem = settingsProblem(pending(draft));
    setNotice(null);
    setError(problem);
    if (problem !== null) return;
    setBusy(true);
    send(draft)
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui salvar.'));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return {
    form: draft?.form ?? null,
    loadError: live.error,
    reload: live.reload,
    // Mudou algo: o "Salvo." e o erro de antes já não valem.
    change: (changes) => {
      setNotice(null);
      setError(null);
      setDraft((now) => now && { ...now, form: { ...now.form, ...changes } });
    },
    save,
    notice,
    error,
    busy,
  };
}
