// Compila o serviço do Windows com o csc.exe do .NET Framework 4 que vem no
// Windows e grava os hashes do fonte e do executável ao lado. Roda só quando o fonte muda:
// o .exe gerado não é versionado; o hash fica em hashes.json, ao lado dele.
//
//   node scripts/build-service.ts
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SERVICE_DIR = join(import.meta.dirname, '..', 'deploy', 'windows', 'service');
export const SERVICE_SOURCE = join(SERVICE_DIR, 'PdvService.cs');
export const SERVICE_EXE = join(SERVICE_DIR, 'PDVConveniencia.exe');
export const SERVICE_HASHES = join(SERVICE_DIR, 'hashes.json');

const CSC = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';

export function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Hash do fonte sem depender de fim de linha (o git pode entregar CRLF ou LF). */
export function sourceHash(file: string): string {
  const normalized = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function compilerVersion(): string {
  const result = spawnSync(CSC, ['/help'], { encoding: 'utf8' });
  const banner = result.stdout.split(/\r?\n/).find((line) => /compiler version/i.test(line));
  return banner?.trim() ?? 'desconhecida';
}

if (import.meta.main) {
  if (!existsSync(CSC)) {
    console.error(`Compilador não encontrado: ${CSC}`);
    process.exit(1);
  }
  const result = spawnSync(
    CSC,
    [
      '/nologo',
      '/target:exe',
      '/platform:x64',
      '/optimize+',
      '/warnaserror+',
      '/codepage:65001',
      '/reference:System.ServiceProcess.dll',
      `/out:${SERVICE_EXE}`,
      SERVICE_SOURCE,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    console.error(`${result.stdout}\n${result.stderr}`);
    process.exit(1);
  }
  const hashes = {
    compiler: compilerVersion(),
    compilerPath: CSC,
    sourceSha256: sourceHash(SERVICE_SOURCE),
    exeSha256: sha256File(SERVICE_EXE),
    builtAt: new Date().toISOString(),
  };
  writeFileSync(SERVICE_HASHES, `${JSON.stringify(hashes, null, 2)}\n`);
  console.log(JSON.stringify(hashes, null, 2));
}
