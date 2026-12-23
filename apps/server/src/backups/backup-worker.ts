// Worker que faz o trabalho pesado do backup (cópia, verificação, compressão) fora da
// thread principal, para que o servidor continue respondendo às vendas (meta P7).
import { parentPort } from 'node:worker_threads';
import { AppError } from '../errors.ts';
import { buildBackupPackage, inspectBackupPackage } from './package.ts';
import type { WorkerRequest, WorkerResponse } from './worker-protocol.ts';

parentPort?.once('message', (request: WorkerRequest) => {
  let response: WorkerResponse;
  try {
    response =
      request.task === 'build'
        ? { ok: true, manifest: buildBackupPackage(request.input) }
        : { ok: true, manifest: inspectBackupPackage(request.input) };
  } catch (error) {
    response = {
      ok: false,
      code: error instanceof AppError ? error.code : 'BACKUP_FAILED',
      message: error instanceof Error ? error.message : String(error),
    };
  }
  parentPort?.postMessage(response);
});
