// Suíte de desempenho: roda as medições (`*-performance.slow.test.ts`), uma
// por vez, mostra a saída e grava os números da versão em `.data/registros/`, com a data e o
// PC, para comparar com as próximas versões. As metas estão em docs/ARQUITETURA.md; a P8
// (abrir o app do caixa) é medida à mão, no PC do caixa.
//
//   npm run perf
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, hostname, totalmem } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const version = (
  JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
).version;
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs');
const started = new Date();
const result = spawnSync(
  process.execPath,
  [vitest, 'run', '--no-file-parallelism', '--silent=false', 'performance.slow'],
  // Medição oficial, com a máquina quieta: a P7 exige a pior espera abaixo do limite.
  {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PDV_PERF_STRICT: '1' },
  },
);
const output = `${result.stdout}${result.stderr}`;
process.stdout.write(output);

const numbers = output
  .split(/\r?\n/)
  .filter((line) => /^(P\d|Estoque com)/.test(line))
  .sort();
const ok = result.status === 0;
const report = [
  `Desempenho da versão ${version}`,
  `Data: ${started.toISOString()}`,
  `PC: ${hostname()}, ${cpus()[0]?.model ?? 'processador desconhecido'}, ` +
    `${String(cpus().length)} núcleos, ${String(Math.round(totalmem() / 2 ** 30))} GB`,
  `Node ${process.version}`,
  `Resultado: ${ok ? 'todas as metas dentro do limite' : 'ALGUMA META FALHOU (veja a saída)'}`,
  '',
  ...numbers,
  '',
  'P8 (abrir o app do caixa até a tela de venda, limite 3 s): medida à mão no PC do caixa.',
  '',
].join('\n');
const dir = join(root, '.data', 'registros');
mkdirSync(dir, { recursive: true });
const file = join(dir, `desempenho-v${version}.txt`);
writeFileSync(file, report, 'utf8');
console.log(`\nNúmeros gravados em ${file}`);
process.exit(result.status ?? 1);
