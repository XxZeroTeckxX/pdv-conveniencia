// Baixa as dependências binárias da release para .cache/ (fora do git) e confere o SHA-256
// duas vezes: contra o arquivo de checksums publicado pela fonte (baixado agora) e contra o
// hash fixado em release-deps.ts. Se qualquer um não bater, para sem usar o arquivo.
//
//   node scripts/fetch-release-deps.ts
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NODE_RUNTIME, type BinaryDependency } from './release-deps.ts';

export const CACHE_DIR = join(import.meta.dirname, '..', '.cache');

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function publishedHash(dependency: BinaryDependency): Promise<string> {
  const response = await fetch(dependency.checksumsUrl);
  if (!response.ok) {
    throw new Error(
      `Não consegui ler ${dependency.checksumsUrl} (HTTP ${String(response.status)}).`,
    );
  }
  const text = await response.text();
  for (const line of text.split('\n')) {
    const [hash, name] = line.trim().split(/\s+\*?/);
    if (name === dependency.fileName && hash !== undefined) return hash.toLowerCase();
  }
  throw new Error(`${dependency.fileName} não aparece em ${dependency.checksumsUrl}.`);
}

/** Garante o arquivo em .cache/ com o hash certo e devolve o caminho. */
export async function fetchDependency(dependency: BinaryDependency): Promise<string> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const target = join(CACHE_DIR, dependency.fileName);

  if (existsSync(target)) {
    const cachedHash = sha256(readFileSync(target));
    if (cachedHash === dependency.sha256) return target;
    throw new Error(
      `PARE: ${target} existe, mas o SHA-256 não bate (${cachedHash}). ` +
        'Não vou usar nem apagar o arquivo: confira a origem dele.',
    );
  }

  const published = await publishedHash(dependency);
  if (published !== dependency.sha256) {
    throw new Error(
      `PARE: o hash publicado pela fonte (${published}) é diferente do fixado ` +
        `(${dependency.sha256}). Nada foi baixado.`,
    );
  }

  console.log(`Baixando ${dependency.name} ${dependency.version} de ${dependency.url} ...`);
  const response = await fetch(dependency.url);
  if (!response.ok) throw new Error(`Download falhou (HTTP ${String(response.status)}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const downloadedHash = sha256(bytes);
  if (downloadedHash !== dependency.sha256) {
    throw new Error(
      `PARE: o arquivo baixado tem SHA-256 ${downloadedHash}, mas a fonte publica ` +
        `${dependency.sha256}. O arquivo foi descartado.`,
    );
  }
  const temporary = `${target}.tmp`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, target);
  console.log(
    `OK: ${dependency.fileName} (${String(bytes.length)} bytes), SHA-256 ${downloadedHash}`,
  );
  return target;
}

if (import.meta.main) {
  try {
    await fetchDependency(NODE_RUNTIME);
  } catch (error) {
    rmSync(join(CACHE_DIR, `${NODE_RUNTIME.fileName}.tmp`), { force: true });
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
