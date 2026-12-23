// Comandos de implantação, chamados pelos scripts .ps1 da release (como administrador).
// Na release fica em app/server/deploy.mjs e é rodado pelo node.exe do próprio pacote.
//
//   node deploy.mjs verificar-pacote
//   node deploy.mjs instalar-arquivos --instalacao <pasta> --dados <pasta>
//   node deploy.mjs atualizar        --instalacao <pasta> --dados <pasta>
//   node deploy.mjs reverter         --instalacao <pasta> --dados <pasta> [--confirmar]
//
// O pacote é a pasta da release onde este arquivo está (duas pastas acima).
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { AppError } from '../errors.ts';
import { readPackageInfo, verifyChecksums } from './package-files.ts';
import { systemEnvironment } from './system-environment.ts';
import { installFiles, revert, update } from './updater.ts';

const PACKAGE_DIR = resolve(import.meta.dirname, '..', '..');

async function main(argv: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      instalacao: { type: 'string' },
      dados: { type: 'string' },
      pacote: { type: 'string' },
      confirmar: { type: 'boolean' },
    },
    allowPositionals: true,
  });
  const command = positionals[0];
  const packageDir = values.pacote === undefined ? PACKAGE_DIR : resolve(values.pacote);

  if (command === 'verificar-pacote') {
    const files = verifyChecksums(packageDir);
    const info = readPackageInfo(packageDir);
    console.log(`Pacote íntegro: versão ${info.versao}, ${String(files)} arquivos conferidos.`);
    return;
  }

  if (values.instalacao === undefined || values.dados === undefined) {
    throw new AppError('USAGE', 'Informe --instalacao <pasta> e --dados <pasta>.');
  }
  const locations = { installRoot: resolve(values.instalacao), dataDir: resolve(values.dados) };

  switch (command ?? '') {
    case 'instalar-arquivos': {
      const result = installFiles(packageDir, locations);
      console.log(JSON.stringify(result));
      return;
    }
    case 'atualizar': {
      const outcome = await update(packageDir, locations, systemEnvironment(locations.dataDir));
      console.log(
        outcome.status === 'updated'
          ? `Atualizado de ${outcome.from} para ${outcome.to}. Backup de antes: ${outcome.backup}`
          : `A versão ${outcome.version} já estava instalada.`,
      );
      return;
    }
    case 'reverter': {
      const result = await revert(
        locations,
        systemEnvironment(locations.dataDir),
        values.confirmar === true,
      );
      console.log(
        `Revertido de ${result.from} para ${result.to}, com os dados do backup ${result.backup}.`,
      );
      return;
    }
    default:
      throw new AppError(
        'USAGE',
        'Comandos: verificar-pacote | instalar-arquivos | atualizar | reverter ' +
          `(pacote: ${join(packageDir)})`,
      );
  }
}

main(process.argv.slice(2)).then(
  () => {
    process.exit(0);
  },
  (error: unknown) => {
    console.error(`Erro: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
