import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CONNECTION,
  loadConnectionConfig,
  parseConnectionConfig,
} from './connection-config.ts';
import { candidatesFor, locateServer } from './server-locator.ts';
import { isAllowedUrl, secureWebPreferences } from './window-security.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempFile(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'pdv-caixa-'));
  dirs.push(dir);
  return join(dir, name);
}

describe('configuração do endereço do servidor', () => {
  it('sem arquivo, vale o endereço que veio no app, sem gravar nada', () => {
    // Gravado, ele venceria o do próximo instalador: trocar o servidor de endereço e instalar
    // de novo pelo link deixaria o app procurando no lugar antigo.
    const file = tempFile('servidor.json');
    expect(loadConnectionConfig(file)).toEqual({ config: DEFAULT_CONNECTION, problem: null });
    expect(existsSync(file)).toBe(false);
  });

  it('lê nome, IP reserva e porta', () => {
    const file = tempFile('servidor.json');
    writeFileSync(file, '\uFEFF{"servidor":"PC-LOJA","ipReserva":"192.168.0.50","porta":8470}');
    expect(loadConnectionConfig(file).config).toEqual({
      servidor: 'PC-LOJA',
      ipReserva: '192.168.0.50',
      porta: 8470,
    });
  });

  it.each([
    [{ servidor: 'http://x' }, /servidor/],
    [{ servidor: 'PC', ipReserva: '999.1.1.1' }, /ipReserva/],
    [{ servidor: 'PC', porta: 0 }, /porta/],
    ['texto', /objeto/],
  ])('recusa %j e explica', (raw, message) => {
    expect(parseConnectionConfig(raw)).toMatch(message);
  });

  it('arquivo estragado: usa o padrão e mostra o problema na tela', () => {
    const file = tempFile('servidor.json');
    writeFileSync(file, '{ quebrado');
    const loaded = loadConnectionConfig(file);
    expect(loaded.config).toEqual(DEFAULT_CONNECTION);
    expect(loaded.problem).toMatch(/não é um JSON válido/);
  });

  it('arquivo que não abre não é chamado de "JSON inválido"', () => {
    // Uma pasta com o nome do arquivo (ou sem permissão, travado): o problema é ler.
    const folder = tempFile('servidor.json');
    mkdirSync(folder);
    const loaded = loadConnectionConfig(folder);
    expect(loaded.config).toEqual(DEFAULT_CONNECTION);
    expect(loaded.problem).toBe(`Não deu para ler ${folder} (é uma pasta, não um arquivo)`);
  });
});

describe('procura do servidor (IP reservado primeiro, nome depois)', () => {
  const config = { servidor: 'PC-LOJA', ipReserva: '192.168.0.50', porta: 8470 };

  it('monta os endereços na ordem certa', () => {
    expect(candidatesFor(config).map((c) => c.origin)).toEqual([
      'http://192.168.0.50:8470',
      'http://PC-LOJA:8470',
    ]);
    expect(candidatesFor({ ...config, ipReserva: null })).toHaveLength(1);
  });

  it('usa o IP reservado mesmo com o nome respondendo: a origem não muda', async () => {
    const tried: string[] = [];
    const found = await locateServer(config, (origin) => {
      tried.push(origin);
      return Promise.resolve(true);
    });
    expect(found?.origin).toBe('http://192.168.0.50:8470');
    expect(tried).toEqual(['http://192.168.0.50:8470']);
  });

  it('troca para o nome só quando o IP reservado não responde', async () => {
    const found = await locateServer(config, (origin) =>
      Promise.resolve(origin.includes('PC-LOJA')),
    );
    expect(found?.origin).toBe('http://PC-LOJA:8470');
  });

  it('nenhum responde: null (o app mostra "Sem conexão com o servidor")', async () => {
    expect(await locateServer(config, () => Promise.resolve(false))).toBeNull();
  });
});

describe('segurança da janela', () => {
  it('sem Node na página, isolamento e sandbox ligados, DevTools só fora da versão instalada', () => {
    expect(secureWebPreferences(true)).toMatchObject({
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
    });
    expect(secureWebPreferences(false).devTools).toBe(true);
  });

  const offline = pathToFileURL(join(tmpdir(), 'app', 'offline', 'offline.html')).href;
  const server = 'http://PC-LOJA:8470';

  it.each([
    ['http://PC-LOJA:8470/', true],
    ['http://PC-LOJA:8470/produtos?x=1', true],
    [`${offline}?tentativa=3`, true],
    ['http://PC-LOJA:9999/', false],
    ['https://PC-LOJA:8470/', false],
    ['https://example.com/', false],
    ['http://192.168.0.50:8470/', false],
    [pathToFileURL(join(tmpdir(), 'outro.html')).href, false],
    ['javascript:alert(1)', false],
    ['nada', false],
  ])('%s → %s', (url, allowed) => {
    expect(isAllowedUrl(url, server, offline)).toBe(allowed);
  });

  it('antes de achar o servidor, só a tela de sem conexão abre', () => {
    expect(isAllowedUrl('http://PC-LOJA:8470/', null, offline)).toBe(false);
    expect(isAllowedUrl(offline, null, offline)).toBe(true);
  });
});
