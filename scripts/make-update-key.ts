// Cria, uma vez só, a chave que assina o instalador do app do caixa.
//
//   node scripts/make-update-key.ts
//
// A chave privada fica em .data/secrets/ (fora do git), numa pasta que só o usuário, o Sistema e
// os Administradores leem, e nunca aparece na tela. A pública vai para
// apps/desktop/src/update-key.ts, dentro do app: é com ela que o caixa confere cada atualização.
// Rodar de novo não troca a chave; só fecha a pasta outra vez, se ela veio de uma cópia.
//
// Projeto noutro PC, ou .data perdida? Traga a cópia da chave para o mesmo lugar. Só se ela se
// perdeu de vez, rode com --nova-chave, gere a release e instale o app em cada caixa mais uma
// vez pelo link: o app já instalado não aceita nada assinado por outra chave.
import { execFileSync } from 'node:child_process';
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cashierAppSignedText, type CashierAppManifest } from '@pdv/domain';

const ROOT = join(import.meta.dirname, '..');
export const PRIVATE_KEY_FILE = join(ROOT, '.data', 'secrets', 'assinatura-app-caixa.pem');
const PUBLIC_KEY_SOURCE = join(ROOT, 'apps', 'desktop', 'src', 'update-key.ts');

export function publicKeyText(key: KeyObject): string {
  return createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');
}

/** Assina a ficha do instalador com a chave dada. */
export function signManifest(
  manifest: Omit<CashierAppManifest, 'assinatura'>,
  key: KeyObject,
): CashierAppManifest {
  const signature = sign(null, Buffer.from(cashierAppSignedText(manifest), 'utf8'), key);
  return { ...manifest, assinatura: signature.toString('base64') };
}

function readKey(privateKeyFile: string): KeyObject {
  return createPrivateKey(readFileSync(privateKeyFile, 'utf8'));
}

export function loadPrivateKey(): KeyObject {
  if (!existsSync(PRIVATE_KEY_FILE)) {
    throw new Error(
      `Falta a chave que assina o app do caixa (${PRIVATE_KEY_FILE}). ` +
        'Traga a cópia dela para esse lugar.',
    );
  }
  return readKey(PRIVATE_KEY_FILE);
}

/** Programa do próprio Windows, pelo caminho completo: no Git Bash, `whoami` é outro. */
function windowsTool(...path: string[]): string {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...path);
}

const SYSTEM = 'S-1-5-18';
const ADMINISTRATORS = 'S-1-5-32-544';

function currentUserSid(): string {
  const text = execFileSync(windowsTool('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
  });
  const sid = /"(S-1-[\d-]+)"/.exec(text)?.[1];
  if (sid === undefined)
    throw new Error('Não consegui ver qual é a conta deste usuário do Windows.');
  return sid;
}

/**
 * Só quem gera a release lê a pasta da chave. Este PC é também o servidor da loja: sem isto, a
 * conta do serviço herda a leitura da pasta do projeto, e quem invadisse o servidor pela rede
 * assinaria um programa que o caixa aceita e instala.
 */
function closeFolder(dir: string): void {
  const grants = [currentUserSid(), SYSTEM, ADMINISTRATORS].map((sid) => `*${sid}:(OI)(CI)F`);
  execFileSync(windowsTool('icacls.exe'), [dir, '/inheritance:r', '/grant:r', ...grants], {
    stdio: 'pipe',
  });
}

/** Contas do Windows (SID) com acesso à pasta ou ao arquivo, fora as que podem ter a chave. */
export function outsidersWithAccess(path: string): string[] {
  // Pelo .NET, sem módulo do PowerShell; o caminho vai por variável, sem aspas para escapar.
  const script =
    '[IO.Directory]::GetAccessControl($env:PDV_CAMINHO)' +
    '.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ' +
    "Where-Object { $_.AccessControlType -eq 'Allow' } | " +
    'ForEach-Object { $_.IdentityReference.Value }';
  const powershell = windowsTool('WindowsPowerShell', 'v1.0', 'powershell.exe');
  const text = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, PDV_CAMINHO: path },
  });
  const allowed = new Set([currentUserSid(), SYSTEM, ADMINISTRATORS]);
  return [...new Set(text.split(/\s+/))].filter((sid) => sid !== '' && !allowed.has(sid));
}

export interface UpdateKeyFiles {
  privateKeyFile: string;
  /** Módulo do app com a chave pública. */
  publicKeySource: string;
}

/** A chave pública que já está no app; `null` se o app ainda não tem nenhuma. */
function publishedKey(publicKeySource: string): string | null {
  if (!existsSync(publicKeySource)) return null;
  return /UPDATE_PUBLIC_KEY = '([^']*)'/.exec(readFileSync(publicKeySource, 'utf8'))?.[1] ?? '';
}

/**
 * Cria a chave, se ainda não há, fecha a pasta dela para as outras contas do Windows e grava a
 * pública dentro do app. Se o app já tem uma pública
 * e a privada dela não está aqui, para: os caixas instalados só aceitam o que ela assina, e
 * trocá-la sem saber os deixaria sem atualização. `newKey` confirma a troca.
 */
export function ensureUpdateKey(files: UpdateKeyFiles, newKey: boolean): 'mantida' | 'criada' {
  const { privateKeyFile, publicKeySource } = files;
  const exists = existsSync(privateKeyFile);
  const published = publishedKey(publicKeySource);
  const current = exists ? publicKeyText(readKey(privateKeyFile)) : null;
  if (published !== null && published !== current && !newKey) {
    throw new Error(
      (exists
        ? `A chave em ${privateKeyFile} não é a do app já publicado. `
        : `Falta a chave do app já publicado (${privateKeyFile}). `) +
        'Traga a cópia certa para esse lugar. Com outra chave, os caixas já instalados deixam ' +
        'de se atualizar. Só se ela se perdeu de vez, rode de novo com --nova-chave, gere a ' +
        'release e instale o app em cada caixa pelo link.',
    );
  }
  mkdirSync(dirname(privateKeyFile), { recursive: true });
  closeFolder(dirname(privateKeyFile));
  if (!exists) {
    const { privateKey } = generateKeyPairSync('ed25519');
    // 'wx': se outro processo criou no meio, falha em vez de trocar a chave.
    writeFileSync(privateKeyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }), {
      flag: 'wx',
    });
  }
  writeFileSync(
    publicKeySource,
    '// Gerado por scripts/make-update-key.ts: chave pública (Ed25519) que confere as atualizações\n' +
      '// do app do caixa. A privada fica só neste computador, fora do git.\n' +
      `export const UPDATE_PUBLIC_KEY = '${publicKeyText(readKey(privateKeyFile))}';\n`,
    'utf8',
  );
  return exists ? 'mantida' : 'criada';
}

if (import.meta.main) {
  const files = { privateKeyFile: PRIVATE_KEY_FILE, publicKeySource: PUBLIC_KEY_SOURCE };
  try {
    const result = ensureUpdateKey(files, process.argv.includes('--nova-chave'));
    const outsiders = outsidersWithAccess(dirname(PRIVATE_KEY_FILE));
    if (outsiders.length > 0) {
      throw new Error(
        `Outras contas do Windows ainda leem a pasta da chave: ${outsiders.join(', ')}`,
      );
    }
    console.log(`Chave ${result}: ${PRIVATE_KEY_FILE}`);
    console.log('Só você, o Sistema e os Administradores conseguem ler essa pasta.');
    console.log(`Chave pública gravada em ${PUBLIC_KEY_SOURCE}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
