// Chave que assina o app do caixa: criada uma vez, e nunca trocada sem querer.
import { createPrivateKey, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cashierAppSignedText } from '@pdv/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ensureUpdateKey,
  publicKeyText,
  signManifest,
  type UpdateKeyFiles,
} from '../scripts/make-update-key.ts';

const MANIFEST = { versao: '1.3.0', tamanho: 10, sha256: 'a'.repeat(64) };

let dir: string;
let files: UpdateKeyFiles;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pdv-chave-'));
  files = {
    privateKeyFile: join(dir, 'segredos', 'assinatura.pem'),
    publicKeySource: join(dir, 'update-key.ts'),
  };
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const publicSource = (): string => readFileSync(files.publicKeySource, 'utf8');
const published = (): string => /UPDATE_PUBLIC_KEY = '([^']+)'/.exec(publicSource())?.[1] ?? '';
const privateKey = () => createPrivateKey(readFileSync(files.privateKeyFile, 'utf8'));

describe('chave que assina o app do caixa', () => {
  it('na primeira vez, cria o par; depois, mantém o mesmo', () => {
    expect(ensureUpdateKey(files, false)).toBe('criada');
    const first = published();
    const { assinatura } = signManifest(MANIFEST, privateKey());
    const key = createPublicKey({ key: Buffer.from(first, 'base64'), format: 'der', type: 'spki' });
    const text = Buffer.from(cashierAppSignedText(MANIFEST));
    expect(verify(null, text, key, Buffer.from(assinatura, 'base64'))).toBe(true);

    expect(ensureUpdateKey(files, false)).toBe('mantida');
    expect(ensureUpdateKey(files, true)).toBe('mantida');
    expect(published()).toBe(first);
  });

  describe('o app já tem uma chave publicada', () => {
    // Os caixas instalados só aceitam o que ela assina: trocá-la os deixa sem atualização.
    it('sem a privada (projeto noutro PC): para e explica, sem criar outra', () => {
      ensureUpdateKey(files, false);
      const before = publicSource();
      rmSync(files.privateKeyFile);
      expect(() => ensureUpdateKey(files, false)).toThrow(/--nova-chave/);
      expect(existsSync(files.privateKeyFile)).toBe(false);
      expect(publicSource()).toBe(before);

      expect(ensureUpdateKey(files, true)).toBe('criada');
      expect(published()).toBe(publicKeyText(privateKey()));
      expect(publicSource()).not.toBe(before);
    });

    it('com a privada de outro par: idem', () => {
      ensureUpdateKey(files, false);
      const before = publicSource();
      const other = generateKeyPairSync('ed25519').privateKey;
      writeFileSync(files.privateKeyFile, other.export({ format: 'pem', type: 'pkcs8' }));
      expect(() => ensureUpdateKey(files, false)).toThrow(/--nova-chave/);
      expect(publicSource()).toBe(before);

      expect(ensureUpdateKey(files, true)).toBe('mantida');
      expect(published()).toBe(publicKeyText(other));
    });
  });
});
