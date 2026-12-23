import { describe, expect, it } from 'vitest';
import {
  cashierAppSignedText,
  MAX_CASHIER_APP_BYTES,
  parseCashierAppManifest,
} from './cashier-app.ts';
import { compareVersions } from './versions.ts';

const VALID = {
  versao: '1.2.0',
  tamanho: 121_452_452,
  sha256: 'a'.repeat(64),
  assinatura: `${'A'.repeat(86)}==`,
};

describe('ficha do instalador do app do caixa', () => {
  it('aceita a ficha certa e ignora campos a mais', () => {
    expect(parseCashierAppManifest({ ...VALID, endereco: 'http://192.168.0.50:8470' })).toEqual(
      VALID,
    );
  });

  it.each([
    ['nada', null],
    ['texto', 'x'],
    ['sem versão', { ...VALID, versao: undefined }],
    ['versão com caminho', { ...VALID, versao: '1.2.0/../..' }],
    ['versão com quebra de linha', { ...VALID, versao: '1.2.0\n' }],
    ['versão com zero à esquerda', { ...VALID, versao: '1.02.0' }],
    ['tamanho em texto', { ...VALID, tamanho: '10' }],
    ['tamanho zero', { ...VALID, tamanho: 0 }],
    ['tamanho quebrado', { ...VALID, tamanho: 1.5 }],
    ['tamanho absurdo', { ...VALID, tamanho: MAX_CASHIER_APP_BYTES + 1 }],
    ['hash maiúsculo', { ...VALID, sha256: 'A'.repeat(64) }],
    ['hash curto', { ...VALID, sha256: 'a'.repeat(63) }],
    ['sem assinatura', { ...VALID, assinatura: '' }],
  ])('recusa: %s', (_name, raw) => {
    expect(parseCashierAppManifest(raw)).toBeNull();
  });

  it('o texto assinado prende a versão, o tamanho e o hash', () => {
    const text = cashierAppSignedText(VALID);
    expect(text).toBe(`pdv-conveniencia-caixa\n1.2.0\n121452452\n${'a'.repeat(64)}\n`);
    expect(cashierAppSignedText({ ...VALID, versao: '1.2.1' })).not.toBe(text);
    expect(cashierAppSignedText({ ...VALID, tamanho: 1 })).not.toBe(text);
  });
});

describe('compareVersions', () => {
  it('compara por número, não por texto', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('0.9.9', '1.0.0')).toBe(-1);
  });
});
