// Atualização do app do caixa contra um servidor HTTP de verdade.
import { createHash, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cashierAppSignedText, type CashierAppManifest } from '@pdv/domain';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AppUpdater,
  installCommand,
  INSTALLER_PATH,
  isSignedByUs,
  MANIFEST_PATH,
  MAX_INSTALL_ATTEMPTS,
  REOPENED_FLAG,
} from './app-updater.ts';
import { UPDATE_PUBLIC_KEY } from './update-key.ts';

// Chaves de mentira, só na memória deste teste.
const ours = generateKeyPairSync('ed25519');
const attacker = generateKeyPairSync('ed25519');
const PUBLIC_KEY = ours.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const INSTALLER = Buffer.alloc(300_000, 'instalador de mentira ');

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function manifestOf(
  versao: string,
  content: Buffer = INSTALLER,
  key = ours.privateKey,
): CashierAppManifest {
  const unsigned = {
    versao,
    tamanho: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
  };
  const assinatura = sign(null, Buffer.from(cashierAppSignedText(unsigned)), key);
  return { ...unsigned, assinatura: assinatura.toString('base64') };
}

async function serve(listener: RequestListener): Promise<string> {
  const server: Server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('sem porta');
  return `http://127.0.0.1:${String(address.port)}`;
}

/** Servidor da loja com esta ficha e este instalador; conta os downloads. */
async function store(manifest: unknown, content: Buffer = INSTALLER) {
  const seen = { downloads: 0 };
  const origin = await serve((request, response) => {
    if (request.url === MANIFEST_PATH) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(manifest));
    } else if (request.url === INSTALLER_PATH) {
      seen.downloads += 1;
      response.end(content);
    } else {
      response.statusCode = 404;
      response.end('{}');
    }
  });
  return { origin, seen };
}

function updaterAt(
  currentVersion: string,
  dir?: string,
  extra: { stalledMs?: number; minFreeBytes?: number } = {},
) {
  const folder = dir ?? join(mkdtempSync(join(tmpdir(), 'pdv-atualiza-')), 'atualizacao');
  if (dir === undefined) {
    cleanups.push(() => {
      rmSync(join(folder, '..'), { recursive: true, force: true });
    });
  }
  const updater = new AppUpdater({
    dir: folder,
    currentVersion,
    publicKey: PUBLIC_KEY,
    installDirs: [tmpdir()],
    ...extra,
  });
  return { updater, dir: folder };
}

const NONE = { status: 'none' };
const readyFor = (versao: string) => expect.objectContaining({ status: 'ready', versao }) as object;
const filesIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

describe('atualização do app do caixa', () => {
  it('baixa a versão nova assinada e instala na próxima abertura, uma vez', async () => {
    const { origin, seen } = await store(manifestOf('1.3.0'));
    const { updater, dir } = updaterAt('1.2.0');

    expect(await updater.takeReady(origin)).toEqual(NONE);
    expect(await updater.check(origin)).toEqual({ status: 'ready', versao: '1.3.0' });
    // Verificar de novo não baixa outra vez.
    expect(await updater.check(origin)).toEqual({ status: 'ready', versao: '1.3.0' });
    expect(seen.downloads).toBe(1);

    const installer = join(dir, 'instalador.exe');
    expect(await updaterAt('1.2.0', dir).updater.takeReady(origin)).toEqual({
      status: 'ready',
      versao: '1.3.0',
      installer,
    });
    expect(readFileSync(installer)).toEqual(INSTALLER);

    // Reaberto já na versão nova: limpa o que sobrou e não instala de novo.
    expect(await updaterAt('1.3.0', dir).updater.takeReady(origin, true)).toEqual(NONE);
    expect(filesIn(dir)).toEqual([]);
  });

  it.each([
    ['a mesma versão', '1.2.0'],
    ['uma versão mais velha, mesmo assinada por nós', '1.1.9'],
  ])('não baixa %s', async (_name, versao) => {
    const { origin, seen } = await store(manifestOf(versao));
    const { updater, dir } = updaterAt('1.2.0');
    expect(await updater.check(origin)).toEqual({ status: 'none' });
    expect(seen.downloads).toBe(0);
    expect(filesIn(dir)).toEqual([]);
  });

  it('servidor sem instalador (versão antiga do sistema): segue como está', async () => {
    const origin = await serve((_request, response) => {
      response.statusCode = 404;
      response.end('{"error":{}}');
    });
    expect(await updaterAt('1.2.0').updater.check(origin)).toEqual({ status: 'none' });
  });

  it.each([
    ['assinada por outra chave', manifestOf('9.9.9', INSTALLER, attacker.privateKey)],
    ['com a versão trocada', { ...manifestOf('1.1.0'), versao: '9.9.9' }],
    ['com o hash trocado', { ...manifestOf('9.9.9'), sha256: 'b'.repeat(64) }],
    ['com o tamanho trocado', { ...manifestOf('9.9.9'), tamanho: 1 }],
  ])('recusa a ficha %s, sem baixar nada', async (_name, manifest) => {
    const { origin, seen } = await store(manifest);
    const { updater, dir } = updaterAt('1.2.0');
    expect(await updater.check(origin)).toEqual({
      status: 'refused',
      reason: 'assinatura não confere',
    });
    expect(seen.downloads).toBe(0);
    expect(filesIn(dir)).toEqual([]);
  });

  it('recusa ficha fora do formato', async () => {
    const { origin } = await store({ versao: '../../x' });
    expect(await updaterAt('1.2.0').updater.check(origin)).toEqual({
      status: 'refused',
      reason: 'ficha fora do formato',
    });
  });

  it('ficha certa, arquivo trocado no caminho: não guarda nada', async () => {
    const other = Buffer.alloc(INSTALLER.length, 'programa falso');
    const { origin } = await store(manifestOf('1.3.0'), other);
    const { updater, dir } = updaterAt('1.2.0');
    await expect(updater.check(origin)).rejects.toThrow('SHA-256 não confere');
    expect(filesIn(dir)).toEqual([]);
    expect(await updater.takeReady(origin)).toEqual(NONE);
  });

  it('arquivo maior que o combinado: para no limite', async () => {
    const { origin } = await store(manifestOf('1.3.0'), Buffer.concat([INSTALLER, INSTALLER]));
    const { updater, dir } = updaterAt('1.2.0');
    await expect(updater.check(origin)).rejects.toThrow('maior que o esperado');
    expect(filesIn(dir)).toEqual([]);
  });

  it('rede cai no meio do download: descarta e baixa inteiro na próxima', async () => {
    const manifest = manifestOf('1.3.0');
    let cut = true;
    const origin = await serve((request, response) => {
      if (request.url === MANIFEST_PATH) {
        response.end(JSON.stringify(manifest));
        return;
      }
      if (!cut) {
        response.end(INSTALLER);
        return;
      }
      response.setHeader('content-length', INSTALLER.length);
      response.write(INSTALLER.subarray(0, 100_000), () => response.destroy());
    });
    const { updater, dir } = updaterAt('1.2.0');
    await expect(updater.check(origin)).rejects.toThrow();
    expect(filesIn(dir)).toEqual([]);
    cut = false;
    expect(await updater.check(origin)).toEqual({ status: 'ready', versao: '1.3.0' });
  });

  it('download que para de andar: desiste em vez de ficar preso', async () => {
    const manifest = manifestOf('1.3.0');
    const origin = await serve((request, response) => {
      if (request.url === MANIFEST_PATH) response.end(JSON.stringify(manifest));
      else response.write(INSTALLER.subarray(0, 1000)); // e nunca termina
    });
    const { updater, dir } = updaterAt('1.2.0', undefined, { stalledMs: 200 });
    await expect(updater.check(origin)).rejects.toThrow();
    expect(filesIn(dir)).toEqual([]);
  });

  it('arquivo mexido no disco depois de baixado: não instala', async () => {
    const { origin } = await store(manifestOf('1.3.0'));
    const { updater, dir } = updaterAt('1.2.0');
    await updater.check(origin);
    writeFileSync(join(dir, 'instalador.exe'), Buffer.alloc(INSTALLER.length, 'outro programa'));
    expect(await updater.takeReady(origin)).toEqual({
      status: 'skipped',
      reason: 'o instalador da 1.3.0 sumiu ou mudou no disco',
    });
    // A ficha fica, com a conta das tentativas; o programa trocado, não.
    expect(filesIn(dir)).toEqual(['pronta.json']);
  });

  it('ficha mexida no disco: não instala', async () => {
    const { origin } = await store(manifestOf('1.3.0'));
    const { updater, dir } = updaterAt('1.2.0');
    await updater.check(origin);
    const fake = Buffer.from('programa falso');
    writeFileSync(join(dir, 'instalador.exe'), fake);
    writeFileSync(
      join(dir, 'pronta.json'),
      JSON.stringify({
        manifest: manifestOf('9.9.9', fake, attacker.privateKey),
        downloads: 1,
        attempts: 0,
      }),
    );
    expect(await updater.takeReady(origin)).toEqual(NONE);
    expect(filesIn(dir)).toEqual([]);
  });

  it('instalação que falha sempre: desiste da versão, mas aceita a seguinte', async () => {
    const first = await store(manifestOf('1.3.0'));
    const { updater, dir } = updaterAt('1.2.0');
    await updater.check(first.origin);
    // O app reabre sempre na 1.2.0: a instalação não funcionou. Cada tentativa é numa abertura:
    // a que vem logo depois do instalador só anota e abre a loja.
    const reasons: string[] = [];
    for (let i = 0; i < MAX_INSTALL_ATTEMPTS; i += 1) {
      expect(await updater.takeReady(first.origin)).toEqual(readyFor('1.3.0'));
      const reopened = await updater.takeReady(first.origin, true);
      reasons.push(reopened.status === 'skipped' ? reopened.reason : reopened.status);
    }
    expect(reasons).toEqual([
      'a 1.3.0 não instalou (tentativa 1 de 3)',
      'a 1.3.0 não instalou (tentativa 2 de 3)',
      'desistiu da 1.3.0: não instalou (3 de 3)',
    ]);
    expect(await updater.takeReady(first.origin)).toEqual(NONE);
    expect(await updater.check(first.origin)).toEqual(NONE);
    expect(first.seen.downloads).toBe(1);
    expect(filesIn(dir)).toEqual(['pronta.json']);

    const second = await store(
      manifestOf('1.3.1', Buffer.from('versão corrigida')),
      Buffer.from('versão corrigida'),
    );
    expect(await updater.check(second.origin)).toEqual({ status: 'ready', versao: '1.3.1' });
    expect(await updater.takeReady(second.origin)).toEqual(readyFor('1.3.1'));
  });

  it('disco quase cheio: nem começa, e não conta como tentativa', async () => {
    // Sem espaço, o instalador tiraria a versão antiga e não conseguiria copiar a nova.
    const { origin } = await store(manifestOf('1.3.0'));
    const { updater, dir } = updaterAt('1.2.0', undefined, { minFreeBytes: 2 ** 60 });
    await updater.check(origin);
    for (let i = 0; i <= MAX_INSTALL_ATTEMPTS; i += 1) {
      expect(await updater.takeReady(origin)).toEqual({
        status: 'skipped',
        reason: 'falta espaço no disco para instalar a 1.3.0',
      });
    }
    // Com espaço, instala na abertura seguinte.
    expect(await updaterAt('1.2.0', dir).updater.takeReady(origin)).toEqual(readyFor('1.3.0'));
  });

  describe('o servidor mudou o que oferece depois do download', () => {
    const OTHER = Buffer.alloc(200_000, 'outro instalador ');
    const notConfirmed = (versao: string) => ({
      status: 'skipped',
      reason: `o servidor não confirmou a ${versao}`,
    });
    /** App 1.2.0 com esta versão já baixada e pronta, e o servidor de onde ela veio. */
    async function withPending(versao: string) {
      const { origin } = await store(manifestOf(versao));
      const at = updaterAt('1.2.0');
      expect(await at.updater.check(origin)).toEqual({ status: 'ready', versao });
      return { ...at, origin };
    }
    /** Servidor que oferece esta versão, mas corta o download no meio. */
    function storeThatCuts(versao: string): Promise<string> {
      return serve((request, response) => {
        if (request.url === MANIFEST_PATH) response.end(JSON.stringify(manifestOf(versao, OTHER)));
        else response.write(OTHER.subarray(0, 1000), () => response.destroy());
      });
    }
    const storeWithError = (status: number): Promise<string> =>
      serve((_request, response) => {
        response.statusCode = status;
        response.end('{"error":{}}');
      });

    it.each([
      ['à versão instalada', '1.2.0'],
      ['a uma mais velha', '1.1.9'],
    ])('voltou %s: a retirada não é instalada, e sai do disco', async (_name, versao) => {
      const { updater, dir } = await withPending('1.3.0');
      const { origin } = await store(manifestOf(versao));
      expect(await updater.takeReady(origin)).toEqual(notConfirmed('1.3.0'));
      expect(await updater.check(origin)).toEqual(NONE);
      expect(filesIn(dir)).toEqual([]);
    });

    it('voltou a um sistema sem o app do caixa: idem', async () => {
      const { updater, dir } = await withPending('1.3.0');
      const origin = await storeWithError(404);
      expect(await updater.takeReady(origin)).toEqual(notConfirmed('1.3.0'));
      expect(await updater.check(origin)).toEqual(NONE);
      expect(filesIn(dir)).toEqual([]);
    });

    it.each([
      ['voltou a uma do meio', '1.4.0', '1.3.0'],
      ['subiu mais uma', '1.3.0', '1.4.0'],
    ])('%s: só instala a que ele oferece agora', async (_name, pending, offered) => {
      const { updater } = await withPending(pending);
      const cut = await storeThatCuts(offered);
      await expect(updater.check(cut)).rejects.toThrow();
      expect(await updater.takeReady(cut)).toEqual(notConfirmed(pending));

      const { origin } = await store(manifestOf(offered, OTHER), OTHER);
      expect(await updater.check(origin)).toEqual({ status: 'ready', versao: offered });
      expect(await updater.takeReady(origin)).toEqual(readyFor(offered));
    });

    it('download da nova falhou e ele voltou atrás: a anterior continua inteira', async () => {
      const { updater, origin } = await withPending('1.3.0');
      await expect(updater.check(await storeThatCuts('1.4.0'))).rejects.toThrow();
      expect(await updater.takeReady(origin)).toEqual(readyFor('1.3.0'));
    });

    it('servidor com problema, ou ficha falsa: não instala nem joga fora', async () => {
      const { updater, origin } = await withPending('1.3.0');
      const busy = await storeWithError(503);
      expect(await updater.check(busy)).toEqual(NONE);
      expect(await updater.takeReady(busy)).toEqual(notConfirmed('1.3.0'));
      const fake = await store(manifestOf('1.2.0', INSTALLER, attacker.privateKey));
      expect((await updater.check(fake.origin)).status).toBe('refused');
      expect(await updater.takeReady(fake.origin)).toEqual(notConfirmed('1.3.0'));
      expect(await updater.takeReady(origin)).toEqual(readyFor('1.3.0'));
    });
  });

  describe('antivírus que apaga o instalador', () => {
    it('ao abrir: a conta das tentativas continua, e o app desiste', async () => {
      const { origin, seen } = await store(manifestOf('1.3.0'));
      const { updater, dir } = updaterAt('1.2.0');
      for (let i = 0; i < MAX_INSTALL_ATTEMPTS; i += 1) {
        expect(await updater.check(origin)).toEqual({ status: 'ready', versao: '1.3.0' });
        expect(await updater.takeReady(origin)).toEqual(readyFor('1.3.0'));
        rmSync(join(dir, 'instalador.exe'));
        // O app reabre na 1.2.0, sem o arquivo.
        expect((await updater.takeReady(origin, true)).status).toBe('skipped');
      }
      expect(await updater.check(origin)).toEqual({ status: 'none' });
      expect(seen.downloads).toBe(MAX_INSTALL_ATTEMPTS);
    });

    it('logo depois de baixar: não baixa 120 MB por hora para sempre', async () => {
      const { origin, seen } = await store(manifestOf('1.3.0'));
      const { updater, dir } = updaterAt('1.2.0');
      for (let i = 0; i < MAX_INSTALL_ATTEMPTS; i += 1) {
        expect(await updater.check(origin)).toEqual({ status: 'ready', versao: '1.3.0' });
        rmSync(join(dir, 'instalador.exe'));
      }
      // Avisa uma vez, para o registro, e para de insistir.
      expect(await updater.check(origin)).toEqual({
        status: 'refused',
        reason: 'o instalador da 1.3.0 some depois de baixado',
      });
      expect(await updater.check(origin)).toEqual({ status: 'none' });
      expect(seen.downloads).toBe(MAX_INSTALL_ATTEMPTS);
    });
  });
});

describe('isSignedByUs', () => {
  it('sem chave pública, ou com uma inválida, recusa tudo', () => {
    expect(isSignedByUs(manifestOf('1.3.0'), PUBLIC_KEY)).toBe(true);
    expect(isSignedByUs(manifestOf('1.3.0'), '')).toBe(false);
    expect(isSignedByUs(manifestOf('1.3.0'), 'lixo')).toBe(false);
  });
});

describe('chave pública que vai no app', () => {
  it('é uma chave Ed25519 de verdade, e não aceita assinatura de outra', () => {
    const key = createPublicKey({
      key: Buffer.from(UPDATE_PUBLIC_KEY, 'base64'),
      format: 'der',
      type: 'spki',
    });
    expect(key.asymmetricKeyType).toBe('ed25519');
    expect(isSignedByUs(manifestOf('1.3.0'), UPDATE_PUBLIC_KEY)).toBe(false);
  });
});

describe('installCommand', () => {
  const PAGE = 'http://192.168.0.50:8470/instalar';

  it('espera o instalador e reabre o app, com os caminhos entre aspas', () => {
    expect(installCommand('C:\\Dados\\PDV Conveniência\\i.exe', 'C:\\App\\PDV.exe', PAGE)).toBe(
      '/d /s /c ""C:\\Dados\\PDV Conveniência\\i.exe" --updated & ' +
        '(if not exist "C:\\App\\PDV.exe" "C:\\Dados\\PDV Conveniência\\i.exe" --updated) & ' +
        `if exist "C:\\App\\PDV.exe" (start "" "C:\\App\\PDV.exe" ${REOPENED_FLAG}) ` +
        `else start "" "${PAGE}""`,
    );
  });

  it('caminho que o cmd interpretaria: não atualiza sozinho', () => {
    expect(installCommand('C:\\100%\\i.exe', 'C:\\App\\PDV.exe', PAGE)).toBeNull();
    expect(installCommand('C:\\i.exe', 'C:\\A"pp\\PDV.exe', PAGE)).toBeNull();
  });
});
