import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE_VERSION } from './app-layout.ts';

/** Versão do sistema: a do `package.json` da raiz (uma versão só para o projeto todo). */
function readAppVersion(): string {
  const file = join(import.meta.dirname, '..', '..', '..', 'package.json');
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'version' in parsed &&
    typeof parsed.version === 'string'
  ) {
    return parsed.version;
  }
  throw new Error(`Versão não encontrada em ${file}`);
}

/** Na release, a versão vem gravada pelo empacotador; no desenvolvimento, do package.json. */
export const APP_VERSION = RELEASE_VERSION ?? readAppVersion();
