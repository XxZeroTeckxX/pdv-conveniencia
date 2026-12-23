// Pacote da release do servidor: pacote.json (o que é) e SHA256SUMS.txt (hash de cada
// arquivo). O instalador e o atualizador conferem tudo antes de tocar na instalação.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { z } from 'zod';
import { AppError } from '../errors.ts';

export const PACKAGE_INFO_FILE = 'pacote.json';
export const CHECKSUMS_FILE = 'SHA256SUMS.txt';

const packageInfoSchema = z.strictObject({
  produto: z.literal('pdv-conveniencia-servidor'),
  versao: z.string().regex(/^\d+\.\d+\.\d+$/),
  node: z.string(),
  geradoEm: z.iso.datetime(),
});

export type PackageInfo = z.infer<typeof packageInfoSchema>;

export function sha256OfFile(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function listFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

/** Grava o SHA256SUMS.txt com todos os arquivos do pacote (caminhos com "/"). */
export function writeChecksums(packageDir: string): number {
  const lines = listFiles(packageDir)
    .map((file) => relative(packageDir, file).split(sep).join('/'))
    .filter((path) => path !== CHECKSUMS_FILE)
    .sort()
    .map((path) => `${sha256OfFile(join(packageDir, ...path.split('/')))}  ${path}`);
  writeFileSync(join(packageDir, CHECKSUMS_FILE), `${lines.join('\n')}\n`, 'utf8');
  return lines.length;
}

/** Confere cada arquivo listado no SHA256SUMS.txt. Qualquer diferença: erro. */
export function verifyChecksums(packageDir: string): number {
  const sumsFile = join(packageDir, CHECKSUMS_FILE);
  if (!existsSync(sumsFile)) {
    throw new AppError('PACKAGE_INVALID', `O pacote não tem ${CHECKSUMS_FILE}.`);
  }
  const lines = readFileSync(sumsFile, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) throw new AppError('PACKAGE_INVALID', `${CHECKSUMS_FILE} está vazio.`);
  for (const line of lines) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match?.[1] || !match[2] || match[2].includes('..')) {
      throw new AppError('PACKAGE_INVALID', `Linha inválida em ${CHECKSUMS_FILE}: ${line}`);
    }
    const file = join(packageDir, ...match[2].split('/'));
    if (!existsSync(file) || !statSync(file).isFile()) {
      throw new AppError('PACKAGE_INVALID', `Falta no pacote: ${match[2]}`);
    }
    if (sha256OfFile(file) !== match[1]) {
      throw new AppError(
        'PACKAGE_INVALID',
        `O arquivo ${match[2]} não confere com o SHA-256 do pacote (corrompido ou alterado).`,
      );
    }
  }
  return lines.length;
}

export function readPackageInfo(packageDir: string): PackageInfo {
  const file = join(packageDir, PACKAGE_INFO_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new AppError('PACKAGE_INVALID', `Não consegui ler ${file}.`, { cause: error });
  }
  const result = packageInfoSchema.safeParse(raw);
  if (!result.success) throw new AppError('PACKAGE_INVALID', `${file} inválido.`);
  return result.data;
}
