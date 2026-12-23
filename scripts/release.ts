// Gera a release do servidor:
//   release/PDV-Conveniencia-Servidor-vX.Y.Z.zip  (+ .sha256)
//
//   release/PDV-Conveniencia-Caixa-Setup-vX.Y.Z.exe (+ .sha256)
//   release/PDV-Conveniencia-Caixa-vX.Y.Z/          kit do caixa para o pen drive:
//     instalador + .sha256, preparar-caixa.ps1 e LEIA-ME.md
//
//   npm run release                  exige a árvore do git limpa
//   npm run release -- --permitir-alteracoes
//   npm run release -- --so-caixa    (só o instalador e o kit do caixa)
//
// O instalador do caixa vai dentro do pacote do servidor: é dele que saem a página
// /instalar e a atualização automática do app. Ele só é gerado de novo quando o app muda
// (scripts/cashier-installer.ts) e é assinado com a chave de scripts/make-update-key.ts.
//
// Conteúdo do pacote:
//   node/node.exe              Node portátil conferido por SHA-256
//   app/server/*.mjs           servidor, linha de comando, deploy e worker de backup
//   app/migrations/  app/web/  migrações e interface compilada
//   app/caixa/                 instalador do app do caixa e a ficha assinada
//   servico/                   PDVConveniencia.exe e o fonte
//   scripts/*.ps1              instalar, configurar, atualizar, reverter, desfazer
//   LEIA-ME.md  pacote.json  SHA256SUMS.txt
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { build } from 'esbuild';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { parseConnectionConfig } from '../apps/desktop/src/connection-config.ts';
import { UPDATE_PUBLIC_KEY } from '../apps/desktop/src/update-key.ts';
import { writeChecksums } from '../apps/server/src/deploy/package-files.ts';
import {
  CASHIER_INSTALLER_FILE,
  CASHIER_MANIFEST_FILE,
} from '../apps/server/src/http/cashier-app-routes.ts';
import {
  SERVICE_EXE,
  SERVICE_HASHES,
  SERVICE_SOURCE,
  sha256File,
  sourceHash,
} from './build-service.ts';
import {
  assertSameApp,
  cashierFingerprint,
  findReusableInstaller,
  recordName,
  setupName,
  type CashierInstaller,
} from './cashier-installer.ts';
import { fetchDependency } from './fetch-release-deps.ts';
import {
  loadPrivateKey,
  outsidersWithAccess,
  PRIVATE_KEY_FILE,
  publicKeyText,
  signManifest,
} from './make-update-key.ts';
import { NODE_RUNTIME } from './release-deps.ts';

const ROOT = join(import.meta.dirname, '..');
const SERVER_SRC = join(ROOT, 'apps', 'server', 'src');

export function readRootVersion(): string {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
  return pkg.version;
}

/** Empacota o servidor em arquivos .mjs autossuficientes (sem node_modules). */
export async function bundleServer(outdir: string, version: string): Promise<void> {
  await build({
    entryPoints: {
      main: join(SERVER_SRC, 'main.ts'),
      cli: join(SERVER_SRC, 'cli.ts'),
      deploy: join(SERVER_SRC, 'deploy', 'deploy-cli.ts'),
      'backup-worker': join(SERVER_SRC, 'backups', 'backup-worker.ts'),
    },
    outdir,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node26',
    outExtension: { '.js': '.mjs' },
    define: {
      __PDV_RELEASE__: 'true',
      __PDV_VERSION__: JSON.stringify(version),
    },
    // Algumas dependências usam require(); no ESM ele precisa ser criado.
    banner: {
      js: "import { createRequire as __pdvCreateRequire } from 'node:module'; const require = __pdvCreateRequire(import.meta.url);",
    },
    legalComments: 'eof',
    logLevel: 'warning',
  });
}

/** Roda uma linha de comando fixa (sem dados de fora), pelo shell (o npm é um .cmd). */
function run(commandLine: string): string {
  const result = spawnSync(commandLine, { cwd: ROOT, encoding: 'utf8', shell: true });
  if (result.status !== 0) {
    throw new Error(`${commandLine} falhou:\n${result.stdout}\n${result.stderr}`);
  }
  return result.stdout;
}

/** Copia um .ps1 com BOM e CRLF, como o Windows PowerShell 5.1 espera. */
function copyWindowsScript(source: string, target: string): void {
  const text = readFileSync(source, 'utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n/g, '\r\n');
  writeFileSync(target, `\uFEFF${text}`, 'utf8');
}

function copyScripts(target: string): void {
  const source = join(ROOT, 'deploy', 'windows', 'scripts');
  mkdirSync(target, { recursive: true });
  for (const name of readdirSync(source).filter((file) => file.endsWith('.ps1'))) {
    copyWindowsScript(join(source, name), join(target, name));
  }
}

function extractNode(zipFile: string, target: string): void {
  const prefix = NODE_RUNTIME.fileName.replace(/\.zip$/, '');
  const wanted = new Set([`${prefix}/node.exe`, `${prefix}/LICENSE`]);
  const entries = unzipSync(readFileSync(zipFile), { filter: (file) => wanted.has(file.name) });
  mkdirSync(target, { recursive: true });
  for (const [name, bytes] of Object.entries(entries)) {
    writeFileSync(join(target, name.slice(prefix.length + 1)), bytes);
  }
  if (!existsSync(join(target, 'node.exe'))) throw new Error('node.exe não encontrado no zip.');
}

function zipDirectory(dir: string, rootName: string): Uint8Array {
  const files: Zippable = {};
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else {
        const name = `${rootName}/${relative(dir, path).split(sep).join('/')}`;
        // O instalador do caixa já é compactado: só guarda, sem gastar tempo.
        const level = entry.name === CASHIER_INSTALLER_FILE ? 0 : 6;
        files[name] = [readFileSync(path), { level }];
      }
    }
  };
  walk(dir);
  return zipSync(files);
}

/** Endereço da loja que o app do caixa usa (config/caixa.json), para mostrar em Ajustes. */
function storeAddress(): string {
  const file = join(ROOT, 'config', 'caixa.json');
  const config = parseConnectionConfig(JSON.parse(readFileSync(file, 'utf8')));
  if (typeof config === 'string') throw new Error(`${file}: ${config}`);
  return `http://${config.ipReserva ?? config.servidor}:${String(config.porta)}`;
}

async function buildServerPackage(
  version: string,
  releaseDir: string,
  cashier: CashierInstaller,
): Promise<void> {
  const name = `PDV-Conveniencia-Servidor-v${version}`;
  const hashes = JSON.parse(readFileSync(SERVICE_HASHES, 'utf8')) as {
    sourceSha256: string;
    exeSha256: string;
  };
  if (sourceHash(SERVICE_SOURCE) !== hashes.sourceSha256) {
    throw new Error('O fonte do serviço mudou desde a compilação: rode scripts/build-service.ts.');
  }
  if (sha256File(SERVICE_EXE) !== hashes.exeSha256) {
    throw new Error('PDVConveniencia.exe não bate com o hash registrado. Pare e confira.');
  }

  const nodeZip = await fetchDependency(NODE_RUNTIME);

  console.log('Compilando a interface...');
  run('npm run build');

  const stage = join(releaseDir, name);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  console.log('Empacotando o servidor...');
  await bundleServer(join(stage, 'app', 'server'), version);
  cpSync(join(ROOT, 'apps', 'server', 'migrations'), join(stage, 'app', 'migrations'), {
    recursive: true,
  });
  cpSync(join(ROOT, 'apps', 'web', 'dist'), join(stage, 'app', 'web'), { recursive: true });
  writeFileSync(join(stage, 'app', 'package.json'), '{ "type": "module" }\n');
  const cashierDir = join(stage, 'app', 'caixa');
  mkdirSync(cashierDir);
  cpSync(
    join(releaseDir, setupName(cashier.manifest.versao)),
    join(cashierDir, CASHIER_INSTALLER_FILE),
  );
  writeFileSync(
    join(cashierDir, CASHIER_MANIFEST_FILE),
    `${JSON.stringify({ ...cashier.manifest, endereco: storeAddress() }, null, 2)}\n`,
  );

  extractNode(nodeZip, join(stage, 'node'));
  mkdirSync(join(stage, 'servico', 'fonte'), { recursive: true });
  cpSync(SERVICE_EXE, join(stage, 'servico', 'PDVConveniencia.exe'));
  cpSync(SERVICE_SOURCE, join(stage, 'servico', 'fonte', 'PdvService.cs'));
  copyScripts(join(stage, 'scripts'));
  cpSync(join(ROOT, 'docs', 'OPERACAO.md'), join(stage, 'LEIA-ME.md'));

  writeFileSync(
    join(stage, 'pacote.json'),
    `${JSON.stringify(
      {
        produto: 'pdv-conveniencia-servidor',
        versao: version,
        node: NODE_RUNTIME.version,
        geradoEm: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
  const files = writeChecksums(stage);

  console.log('Compactando...');
  const zipPath = join(releaseDir, `${name}.zip`);
  const zipped = zipDirectory(stage, name);
  writeFileSync(zipPath, zipped);
  const zipHash = createHash('sha256').update(zipped).digest('hex');
  writeFileSync(`${zipPath}.sha256`, `${zipHash}  ${name}.zip\n`);

  console.log(`OK: ${zipPath}`);
  console.log(`    ${String(files)} arquivos, ${(zipped.length / 1024 / 1024).toFixed(1)} MB`);
  console.log(`    SHA-256 ${zipHash}`);
}

/** O app do caixa já compilado e o jeito de gerar o instalador dele, se for preciso. */
interface CashierBuild {
  fingerprint: string;
  publicKey: string;
  /** A versão já tem tag: não pode ser refeita com outro app dentro. */
  isReleased: boolean;
  /** Gera e assina o instalador desta versão, com o registro ao lado. */
  makeInstaller: () => CashierInstaller;
}

function compileCashierApp(version: string, releaseDir: string): CashierBuild {
  const privateKey = loadPrivateKey();
  if (publicKeyText(privateKey) !== UPDATE_PUBLIC_KEY) {
    throw new Error(
      'A chave que assina não é a do app (apps/desktop/src/update-key.ts): o caixa recusaria ' +
        'a atualização. Traga a cópia da chave certa.',
    );
  }
  if (outsidersWithAccess(dirname(PRIVATE_KEY_FILE)).length > 0) {
    console.warn(
      'AVISO: outras contas deste PC conseguem ler a chave que assina o app do caixa. ' +
        'Para fechar a pasta: node scripts/make-update-key.ts',
    );
  }
  run('npm run build -w @pdv/desktop');
  const fingerprint = cashierFingerprint(join(ROOT, 'apps', 'desktop'));
  return {
    fingerprint,
    publicKey: UPDATE_PUBLIC_KEY,
    isReleased: run(`git tag --list v${version}`).trim() !== '',
    makeInstaller: () => {
      console.log('Gerando o instalador do caixa...');
      run(
        'npx electron-builder --projectDir apps/desktop --win --x64 --publish never ' +
          `-c.extraMetadata.version=${version}`,
      );
      const setupFile = setupName(version);
      const setup = join(releaseDir, setupFile);
      cpSync(join(releaseDir, 'caixa', setupFile), setup);
      const setupHash = sha256File(setup);
      writeFileSync(`${setup}.sha256`, `${setupHash}  ${setupFile}\n`);
      const installer: CashierInstaller = {
        manifest: signManifest(
          { versao: version, tamanho: statSync(setup).size, sha256: setupHash },
          privateKey,
        ),
        impressao: fingerprint,
      };
      writeFileSync(
        join(releaseDir, recordName(version)),
        `${JSON.stringify(installer, null, 2)}\n`,
      );
      console.log(`OK: ${setup}`);
      console.log(`    SHA-256 ${setupHash}`);
      return installer;
    },
  };
}

/**
 * O instalador do caixa (o anterior, se o app não mudou) e o kit do pen drive, o plano B para
 * quando o link não funciona. O kit sai em toda release: o script e o guia que vão nele mudam
 * sem o app mudar.
 */
export function buildCashierPackage(
  version: string,
  releaseDir: string,
  build: CashierBuild,
): CashierInstaller {
  if (build.isReleased) assertSameApp(releaseDir, version, build.fingerprint);
  const reusable = findReusableInstaller(releaseDir, version, build.fingerprint, build.publicKey);
  if (reusable !== null) {
    console.log(`App do caixa sem mudança: segue o instalador ${reusable.manifest.versao}.`);
  }
  const installer = reusable ?? build.makeInstaller();

  const setupFile = setupName(installer.manifest.versao);
  const kit = join(releaseDir, `PDV-Conveniencia-Caixa-v${version}`);
  rmSync(kit, { recursive: true, force: true });
  mkdirSync(kit, { recursive: true });
  cpSync(join(releaseDir, setupFile), join(kit, setupFile));
  writeFileSync(join(kit, `${setupFile}.sha256`), `${installer.manifest.sha256}  ${setupFile}\n`);
  copyWindowsScript(
    join(ROOT, 'deploy', 'windows', 'caixa', 'preparar-caixa.ps1'),
    join(kit, 'preparar-caixa.ps1'),
  );
  cpSync(join(ROOT, 'docs', 'OPERACAO.md'), join(kit, 'LEIA-ME.md'));
  console.log(`OK: ${kit}`);
  return installer;
}

async function main(): Promise<void> {
  const allowDirty = process.argv.includes('--permitir-alteracoes');
  const onlyCashier = process.argv.includes('--so-caixa');
  const version = readRootVersion();

  console.log(`Release ${version}`);
  const dirty = run('git status --porcelain').trim();
  if (dirty !== '' && !allowDirty) {
    throw new Error('Há alterações não commitadas. Commite antes ou use --permitir-alteracoes.');
  }

  const releaseDir = join(ROOT, 'release');
  const cashier = buildCashierPackage(version, releaseDir, compileCashierApp(version, releaseDir));
  if (!onlyCashier) await buildServerPackage(version, releaseDir, cashier);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
