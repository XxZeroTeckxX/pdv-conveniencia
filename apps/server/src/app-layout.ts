// Onde o programa encontra os próprios arquivos, no desenvolvimento (TypeScript direto do
// repositório) e na release (arquivos .mjs empacotados pelo esbuild, que define
// __PDV_RELEASE__ e __PDV_VERSION__).
//
// Desenvolvimento:  apps/server/src/*.ts      apps/server/migrations   apps/web/dist
// Release:          app/server/*.mjs          app/migrations           app/web
//
// O instalador do app do caixa só existe na release, em app/caixa.
import { join } from 'node:path';

declare const __PDV_RELEASE__: boolean | undefined;
declare const __PDV_VERSION__: string | undefined;

export const IS_RELEASE = typeof __PDV_RELEASE__ !== 'undefined' && __PDV_RELEASE__;

/** Versão gravada na release pelo empacotador; `null` no desenvolvimento. */
export const RELEASE_VERSION: string | null =
  typeof __PDV_VERSION__ !== 'undefined' ? __PDV_VERSION__ : null;

const here = import.meta.dirname;

/** Nos dois casos, as migrações ficam uma pasta acima do código do servidor. */
export const MIGRATIONS_DIR = join(here, '..', 'migrations');

export const WEB_DIR = IS_RELEASE ? join(here, '..', 'web') : join(here, '..', '..', 'web', 'dist');

export const CASHIER_APP_DIR: string | null = IS_RELEASE ? join(here, '..', 'caixa') : null;

export const BACKUP_WORKER_URL = IS_RELEASE
  ? new URL('./backup-worker.mjs', import.meta.url)
  : new URL('./backups/backup-worker.ts', import.meta.url);
