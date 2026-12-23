// Compila o app do caixa: src/main.ts -> dist/main.cjs (o Electron roda CommonJS no
// processo principal) e copia as telas próprias (sem conexão, atualizando) para dist/offline.
// O endereço do servidor da loja (config/caixa.json) vai dentro do app: quem instala pelo
// link não precisa configurar nada.
//   node build.ts           refaz a dist, que o instalador empacota
//   node build.ts <pasta>   compila em outra pasta, sem tocar na dist (testes)
import { cpSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { parseConnectionConfig } from './src/connection-config.ts';

const here = import.meta.dirname;
const target = process.argv[2];
const dist = target ?? join(here, 'dist');

const serverFile = join(here, '..', '..', 'config', 'caixa.json');
const server = parseConnectionConfig(JSON.parse(readFileSync(serverFile, 'utf8')));
if (typeof server === 'string') throw new Error(`${serverFile}: ${server}`);

// Só a dist é nossa para apagar; na pasta pedida, os arquivos são apenas gravados por cima.
if (target === undefined) rmSync(dist, { recursive: true, force: true });
await build({
  // Os caminhos nos comentários do resultado partem daqui: sem fixar, a impressão digital da
  // release mudaria conforme a pasta de onde o comando é chamado.
  absWorkingDir: here,
  entryPoints: [join(here, 'src', 'main.ts')],
  outfile: join(dist, 'main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  define: { __PDV_CAIXA_SERVIDOR__: JSON.stringify(server) },
  logLevel: 'warning',
});
cpSync(join(here, 'offline'), join(dist, 'offline'), { recursive: true });
console.log(`App do caixa compilado em ${dist}`);
