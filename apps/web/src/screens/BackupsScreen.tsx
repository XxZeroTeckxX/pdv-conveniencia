// Ajustes › Backup (só o administrador): a cópia para o Google Drive, as
// cópias deste computador, com restauração, e os horários das automáticas.
import { useRef, useState } from 'react';
import { RESTORE_HEAD_BYTES, restoreFileProblem } from '@pdv/domain';
import {
  ApiError,
  apiGet,
  apiSend,
  apiUploadZip,
  BACKUP_TIMEOUT_MS,
  errorFrom,
  errorText,
} from '../api/client.ts';
import type { BackupItem, BackupsResponse, RestoreResponse } from '../api/types.ts';
import { Dialog } from '../components/Dialog.tsx';
import { ErrorMessage, LoadError, OkMessage } from '../components/Message.tsx';
import { useLive } from '../components/useLive.ts';
import { BACKUP_KIND_LABELS, formatSize, restoredText } from '../logic/labels.ts';
import { scheduleFields } from '../logic/settings-form.ts';
import { dayAndTime } from '../logic/text.ts';
import { useSession } from '../session/SessionContext.tsx';
import { NumberInText, SettingsCard } from './settings/SettingsForm.tsx';
import { useSettingsForm } from './settings/useSettingsForm.ts';

const RESTORE_WORD = 'RESTAURAR';
const FIRST_ROWS = 10;
const MAX_TIMES = 6;

type RestoreTarget = { kind: 'list'; item: BackupItem } | { kind: 'file'; file: File };

function loadBackups(background: boolean): Promise<BackupsResponse> {
  return apiGet<BackupsResponse>('/api/backups', { background });
}

/** O que há de errado com o arquivo escolhido, pelo começo dele, sem enviar nada. */
async function chosenFileProblem(file: File): Promise<string | null> {
  try {
    const head = await file.slice(0, RESTORE_HEAD_BYTES).arrayBuffer();
    return restoreFileProblem(file.size, new Uint8Array(head));
  } catch {
    return 'Não consegui ler o arquivo. Escolha de novo.';
  }
}

/** Baixa o arquivo para o Drive e devolve o nome dele. */
async function downloadExport(): Promise<string> {
  let response: Response;
  try {
    response = await fetch('/api/backups/export', {
      cache: 'no-store',
      signal: AbortSignal.timeout(BACKUP_TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Sem conexão com o servidor. Tente de novo.');
  }
  if (!response.ok) throw errorFrom(response.status, await response.json().catch(() => null));
  const name =
    /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ??
    'pdv-exportacao.zip';
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
  return name;
}

function RestoreDialog({
  target,
  onCancel,
  onDone,
}: {
  target: RestoreTarget;
  onCancel: () => void;
  onDone: (result: RestoreResponse) => void;
}) {
  const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const what =
    target.kind === 'list'
      ? `a cópia de ${target.item.createdAt === null ? '?' : dayAndTime(target.item.createdAt)}`
      : `o arquivo ${target.file.name}`;

  const submit = (): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const request =
      target.kind === 'list'
        ? apiSend<RestoreResponse>(
            'POST',
            '/api/backups/restore',
            { kind: target.item.kind, fileName: target.item.fileName, confirmation: word },
            { timeoutMs: BACKUP_TIMEOUT_MS },
          )
        : apiUploadZip<RestoreResponse>(
            `/api/backups/restore-file?confirmacao=${encodeURIComponent(word)}`,
            target.file,
          );
    request.then(onDone).catch((reason: unknown) => {
      setError(errorText(reason, 'Não consegui restaurar.'));
      setBusy(false);
    });
  };

  return (
    <Dialog
      title={`Restaurar ${what}?`}
      busy={busy}
      error={error}
      actions={
        <button type="submit" className="danger" disabled={busy || word !== RESTORE_WORD}>
          {busy ? 'Restaurando…' : 'Restaurar'}
        </button>
      }
      onClose={onCancel}
      onSubmit={submit}
    >
      <ul>
        <li>O sistema volta a ser como era nessa cópia: vendas, estoque, usuários e PINs.</li>
        <li>O que há agora é guardado antes, e dá para voltar.</li>
        <li>Ninguém vende enquanto isso. Depois, todos entram de novo.</li>
      </ul>
      <label>
        Para confirmar, escreva {RESTORE_WORD}
        <input
          value={word}
          autoFocus
          onChange={(e) => {
            setWord(e.target.value.toUpperCase());
          }}
        />
      </label>
    </Dialog>
  );
}

function BackupTable({
  backups,
  busy,
  onRestore,
}: {
  backups: readonly BackupItem[];
  busy: boolean;
  onRestore: (item: BackupItem) => void;
}) {
  const [all, setAll] = useState(false);
  if (backups.length === 0) return <p className="soft">Nenhuma ainda.</p>;
  // Das mais novas para as mais antigas; a que não abre fica no fim, com o motivo.
  const sorted = [...backups].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return (
    <>
      <table className="table compact">
        <tbody>
          {(all ? sorted : sorted.slice(0, FIRST_ROWS)).map((item) => (
            <tr key={item.fileName}>
              <td>
                {item.createdAt === null ? item.fileName : dayAndTime(item.createdAt)}
                {item.createdAt === null ? (
                  <small className="negative">Não abre: {item.problem}</small>
                ) : (
                  <small>{BACKUP_KIND_LABELS[item.kind]}</small>
                )}
              </td>
              <td className="soft">
                {formatSize(item.sizeBytes)}
                {item.appVersion !== null && <small>versão {item.appVersion}</small>}
              </td>
              <td className="row-actions">
                <button
                  type="button"
                  disabled={busy || item.createdAt === null}
                  onClick={() => {
                    onRestore(item);
                  }}
                >
                  Restaurar
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!all && sorted.length > FIRST_ROWS && (
        <div className="actions">
          <button
            type="button"
            onClick={() => {
              setAll(true);
            }}
          >
            Mostrar todas ({sorted.length})
          </button>
        </div>
      )}
    </>
  );
}

function ScheduleForm() {
  const settings = useSettingsForm(scheduleFields);
  return (
    <SettingsCard settings={settings}>
      {({ backupTimes: times, exportReminderDays }) => {
        const setTimes = (backupTimes: string[]): void => {
          settings.change({ backupTimes });
        };
        return (
          <>
            <h2>Cópias automáticas</h2>
            <div className="inline times">
              Todo dia às
              {times.map((time, index) => (
                <span key={index} className="time-item">
                  <input
                    type="time"
                    aria-label={`Horário ${String(index + 1)}`}
                    value={time}
                    onChange={(e) => {
                      setTimes(times.map((t, i) => (i === index ? e.target.value : t)));
                    }}
                  />
                  {times.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Tirar o horário ${time}`}
                      onClick={() => {
                        setTimes(times.filter((_, i) => i !== index));
                      }}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
              {times.length < MAX_TIMES && (
                <button
                  type="button"
                  onClick={() => {
                    setTimes([...times, '12:00']);
                  }}
                >
                  Mais um horário
                </button>
              )}
            </div>
            <NumberInText
              before="Lembrar de salvar no Google Drive a cada"
              after="dias"
              value={exportReminderDays}
              onChange={(days) => {
                settings.change({ exportReminderDays: days });
              }}
            />
          </>
        );
      }}
    </SettingsCard>
  );
}

export function BackupsScreen() {
  const { refresh: refreshSession, enterAgain } = useSession();
  const {
    data,
    error: loadError,
    reload,
  } = useLive(loadBackups, 'Não consegui carregar as cópias.');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState<RestoreTarget | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const choose = (target: RestoreTarget): void => {
    setNotice(null);
    setError(null);
    if (target.kind === 'list') {
      setRestoring(target);
      return;
    }
    void chosenFileProblem(target.file).then((problem) => {
      setError(problem);
      if (problem === null) setRestoring(target);
    });
  };

  const run = (work: () => Promise<string>): void => {
    setBusy(true);
    setNotice(null);
    setError(null);
    work()
      .then(setNotice)
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não deu certo. Tente de novo.'));
      })
      .finally(() => {
        setBusy(false);
        reload();
        refreshSession().catch(() => undefined);
      });
  };

  const reminder = data?.status.exportReminder ?? null;
  const automaticError = data?.status.lastAutomaticError ?? null;

  return (
    <div className="stack">
      <section className="tag stack">
        <div>
          <h2>Cópia para o Google Drive</h2>
          <p>
            Se o computador do servidor quebrar, é ela que salva os dados da loja. Baixe, copie para
            um pen drive e, num computador com internet, ponha no Google Drive.
          </p>
        </div>
        {reminder !== null && (
          <p>
            {reminder.lastExportAt === null ? (
              <strong>Nenhuma cópia foi baixada ainda.</strong>
            ) : (
              <>
                Última: {dayAndTime(reminder.lastExportAt)}.
                {reminder.due && <strong> Está na hora de baixar outra.</strong>}
              </>
            )}
          </p>
        )}
        <div className="actions">
          <button
            type="button"
            className="primary big"
            disabled={busy}
            onClick={() => {
              run(
                async () =>
                  `${await downloadExport()} baixado: está na pasta Downloads deste computador, ` +
                  'se você não escolheu outra. Agora copie para o pen drive e leve ao Google Drive.',
              );
            }}
          >
            Baixar cópia
          </button>
        </div>
      </section>

      <OkMessage text={notice} />
      <ErrorMessage text={error} />
      <ErrorMessage text={data?.status.clockWarning ?? null} />
      <ErrorMessage
        text={
          automaticError === null ? null : `A última cópia automática falhou: ${automaticError}`
        }
      />

      <section className="card">
        <div className="card-header">
          <h2>Cópias no servidor</h2>
          <div className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                run(async () => {
                  await apiSend('POST', '/api/backups', undefined, {
                    timeoutMs: BACKUP_TIMEOUT_MS,
                  });
                  return 'Cópia feita.';
                });
              }}
            >
              Copiar agora
            </button>
            <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}>
              Restaurar de um arquivo
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".zip"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) choose({ kind: 'file', file });
              }}
            />
          </div>
        </div>
        <LoadError text={loadError} onRetry={reload} />
        {data === null ? (
          loadError === null && <p className="soft">Carregando…</p>
        ) : (
          <BackupTable
            backups={data.backups}
            busy={busy}
            onRestore={(item) => {
              choose({ kind: 'list', item });
            }}
          />
        )}
      </section>

      <ScheduleForm />

      {restoring !== null && (
        <RestoreDialog
          target={restoring}
          onCancel={() => {
            setRestoring(null);
          }}
          onDone={(result) => {
            setRestoring(null);
            // Depois de restaurar, todos entram de novo: a sessão some e volta a tela do PIN.
            enterAgain(restoredText(result)).catch(() => undefined);
          }}
        />
      )}
    </div>
  );
}
