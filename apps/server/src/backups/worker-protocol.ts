import { Worker } from 'node:worker_threads';
import { BACKUP_WORKER_URL } from '../app-layout.ts';
import { AppError } from '../errors.ts';
import type { BackupManifest } from './manifest.ts';
import type { BuildPackageInput, InspectPackageInput } from './package.ts';

export type WorkerRequest =
  { task: 'build'; input: BuildPackageInput } | { task: 'inspect'; input: InspectPackageInput };

export type WorkerResponse =
  { ok: true; manifest: BackupManifest } | { ok: false; code: string; message: string };

const WORKER_URL = BACKUP_WORKER_URL;

function isWorkerResponse(message: unknown): message is WorkerResponse {
  return (
    typeof message === 'object' &&
    message !== null &&
    typeof (message as { ok?: unknown }).ok === 'boolean'
  );
}

/** Roda uma tarefa de pacote num worker novo e devolve o manifesto (ou o erro original). */
export function runPackageTask(
  request: WorkerRequest,
  workerUrl: URL = WORKER_URL,
): Promise<BackupManifest> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl);
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      action();
      void worker.terminate();
    };
    // Só a resposta conta: com o servidor em --watch (npm run dev), o Node avisa
    // pelo mesmo canal os módulos que o worker carrega, antes da resposta.
    worker.on('message', (message: unknown) => {
      if (!isWorkerResponse(message)) return;
      finish(() => {
        if (message.ok) resolve(message.manifest);
        else reject(new AppError(message.code, message.message));
      });
    });
    worker.once('error', (error: unknown) => {
      finish(() => {
        reject(
          error instanceof Error
            ? error
            : new AppError('BACKUP_FAILED', `Falha no processo do backup: ${String(error)}`),
        );
      });
    });
    worker.once('exit', (code) => {
      finish(() => {
        reject(
          new AppError('BACKUP_FAILED', `O processo do backup parou (código ${String(code)}).`),
        );
      });
    });
    worker.postMessage(request);
  });
}
