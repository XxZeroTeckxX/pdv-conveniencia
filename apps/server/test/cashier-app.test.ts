// Página /instalar, download do instalador e ficha do app do caixa.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import {
  CASHIER_INSTALLER_FILE,
  CASHIER_MANIFEST_FILE,
  loadCashierApp,
} from '../src/http/cashier-app-routes.ts';
import { startAuthApp } from './helpers/auth-app.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';

const INSTALLER = 'instalador de mentira '.repeat(5000);
const MANIFEST = {
  versao: '1.2.0',
  tamanho: Buffer.byteLength(INSTALLER),
  sha256: createHash('sha256').update(INSTALLER).digest('hex'),
  assinatura: `${'A'.repeat(86)}==`,
};
const ADDRESS = 'http://192.168.0.50:8470';

function packageDir(manifest: unknown, installer: string | null = INSTALLER): string {
  const dir = makeTempDir();
  writeFiles(dir, {
    [CASHIER_MANIFEST_FILE]: typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
    ...(installer === null ? {} : { [CASHIER_INSTALLER_FILE]: installer }),
  });
  return dir;
}

async function start(dir: string | null, isInMaintenance = false) {
  const webDir = makeTempDir();
  writeFiles(webDir, { 'index.html': '<div id="root"></div>' });
  return startAuthApp({
    extra: {
      webDir,
      cashierApp: loadCashierApp(dir),
      isInMaintenance: () => isInMaintenance,
    },
  });
}

describe('app do caixa pelo servidor', () => {
  it('sem login: a página, a ficha e o instalador inteiro', async () => {
    const { app } = await start(packageDir({ ...MANIFEST, endereco: ADDRESS }));

    const page = await app.inject({ method: 'GET', url: '/instalar' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toContain('Baixar o app do caixa');
    expect(page.body).toContain('Versão 1.2.0');
    expect(page.body).toContain('href="/instalar/app-do-caixa.exe"');
    // Caixa sem o app (instalação interrompida): daqui também dá para vender.
    expect(page.body).toContain('<a href="/">neste navegador</a>');

    const manifest = await app.inject({ method: 'GET', url: '/api/cashier-app' });
    expect(manifest.statusCode).toBe(200);
    expect(manifest.headers['cache-control']).toBe('no-store');
    expect(manifest.json()).toEqual({ ...MANIFEST, endereco: ADDRESS });

    const file = await app.inject({ method: 'GET', url: '/instalar/app-do-caixa.exe' });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-disposition']).toBe(
      'attachment; filename="PDV-Conveniencia-Caixa-Setup-v1.2.0.exe"',
    );
    expect(file.headers['content-length']).toBe(String(MANIFEST.tamanho));
    expect(createHash('sha256').update(file.rawPayload).digest('hex')).toBe(MANIFEST.sha256);
  });

  it('a página ensina a passar pelas duas janelas do Edge', async () => {
    // Conferido no Edge 159: três pontos › Manter e, na janela seguinte, a opção de seguir fica
    // escondida na setinha do botão Excluir.
    const { app } = await start(packageDir(MANIFEST));
    const text = (await app.inject({ method: 'GET', url: '/instalar' })).body.replace(
      /<[^>]+>/g,
      '',
    );
    expect(text).toContain('clique nos três pontos e em Manter');
    expect(text).toContain('na setinha ao lado de Excluir e em Manter mesmo assim');
  });

  it('sem instalador na instalação: a página explica, e não cai na tela de vendas', async () => {
    const { app } = await start(null);
    const page = await app.inject({ method: 'GET', url: '/instalar' });
    expect(page.statusCode).toBe(404);
    expect(page.body).toContain('Instalador não encontrado');
    expect(page.body).not.toContain('id="root"');
    const manifest = await app.inject({ method: 'GET', url: '/api/cashier-app' });
    expect(manifest.statusCode).toBe(404);
    expect(manifest.json()).toMatchObject({ error: { code: 'NO_CASHIER_APP' } });
    const file = await app.inject({ method: 'GET', url: '/instalar/app-do-caixa.exe' });
    expect(file.statusCode).toBe(302);
  });

  it.each(['/instalar/', '/Instalar', '/INSTALAR/', '/Instalar?de=ajustes'])(
    'digitado como %s, o endereço ainda é o de instalar',
    async (url) => {
      const { app } = await start(packageDir(MANIFEST));
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe('/instalar');
    },
  );

  it('outro endereço parecido é da interface', async () => {
    const { app } = await start(packageDir(MANIFEST));
    expect((await app.inject({ method: 'GET', url: '/instalar-agora' })).body).toContain(
      'id="root"',
    );
  });

  it('durante uma restauração, o app não busca atualização', async () => {
    const { app } = await start(packageDir(MANIFEST), true);
    expect((await app.inject({ method: 'GET', url: '/api/cashier-app' })).statusCode).toBe(503);
  });

  it('download parado no meio não segura o desligamento do servidor', async () => {
    // Bem maior do que cabe nos buffers da rede: o servidor fica com a resposta pela metade.
    const big = 'x'.repeat(32 * 1024 * 1024);
    const { app } = await start(packageDir({ ...MANIFEST, tamanho: big.length }, big));
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as AddressInfo;
    const client = connect(port, '127.0.0.1');
    client.on('error', () => undefined); // a conexão é cortada pelo servidor, de propósito
    try {
      client.write('GET /instalar/app-do-caixa.exe HTTP/1.1\r\nHost: loja\r\n\r\n');
      const [firstChunk] = (await once(client, 'data')) as [Buffer];
      expect(firstChunk.toString('latin1')).toContain('200 OK');
      client.pause();

      const closed = app.close().then(() => 'desligou');
      expect(await Promise.race([closed, sleep(3000).then(() => 'esperando')])).toBe('desligou');
    } finally {
      client.destroy();
    }
  });

  it.each([
    ['ficha que não é JSON', 'x', INSTALLER],
    ['ficha sem hash', { ...MANIFEST, sha256: '' }, INSTALLER],
    ['sem o instalador', MANIFEST, null],
    ['instalador cortado', MANIFEST, INSTALLER.slice(1)],
  ])('não oferece instalador incompleto: %s', (_name, manifest, installer) => {
    expect(loadCashierApp(packageDir(manifest, installer))).toBeNull();
  });

  it('endereço estranho na ficha não vai para a tela; pasta que não existe não é erro', () => {
    expect(
      loadCashierApp(packageDir({ ...MANIFEST, endereco: 'javascript:alert(1)' }))?.address,
    ).toBeNull();
    expect(loadCashierApp(join(makeTempDir(), 'nada'))).toBeNull();
  });
});
