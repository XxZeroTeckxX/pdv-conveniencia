import { describe, expect, it } from 'vitest';
import { installAddress, installedAppVersion, networkOrigin } from './cashier-app.ts';

describe('installedAppVersion', () => {
  it('acha a versão do app, e só dele', () => {
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/150.0.0.0';
    expect(installedAppVersion(`${chrome} Electron/45.8.2 Safari/537.36 PDVCaixa/1.2.0`)).toBe(
      '1.2.0',
    );
    expect(installedAppVersion(`${chrome} Safari/537.36`)).toBeNull();
  });
});

describe('networkOrigin', () => {
  it('no PC do servidor (localhost) não há endereço que sirva para os outros', () => {
    expect(networkOrigin('http://192.168.0.50:8470')).toBe('http://192.168.0.50:8470');
    expect(networkOrigin('http://pc-loja:8470')).toBe('http://pc-loja:8470');
    expect(networkOrigin('http://localhost:8470')).toBeNull();
    expect(networkOrigin('http://127.0.0.1:8470')).toBeNull();
    expect(networkOrigin('http://[::1]:8470')).toBeNull();
  });
});

describe('installAddress', () => {
  const RELEASE = 'http://192.168.0.50:8470';

  it('o IP do servidor mudou: mostra o endereço que está funcionando', () => {
    expect(installAddress(RELEASE, 'http://192.168.0.77:8470')).toBe(
      'http://192.168.0.77:8470/instalar',
    );
    expect(installAddress(null, 'http://pc-loja:8470')).toBe('http://pc-loja:8470/instalar');
  });

  it('no PC do servidor, que se abre por localhost: o endereço gravado na release', () => {
    expect(installAddress(RELEASE, 'http://localhost:8470')).toBe(`${RELEASE}/instalar`);
    expect(installAddress(null, 'http://localhost:8470')).toBeNull();
  });
});
