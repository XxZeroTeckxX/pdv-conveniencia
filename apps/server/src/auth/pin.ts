// Hash do PIN: scrypt com sal aleatório, comparação em tempo
// constante. Formato guardado: scrypt$N$r$p$sal$hash (base64).
import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

const N = 16_384;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;

function scrypt(pin: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(pin, salt, KEY_LENGTH, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await scrypt(pin, salt, { N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

/** `false` também para hash em formato desconhecido (nunca lança por causa do hash). */
export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltText, keyText] = parts;
  const salt = Buffer.from(saltText ?? '', 'base64');
  const expected = Buffer.from(keyText ?? '', 'base64');
  if (salt.length === 0 || expected.length !== KEY_LENGTH) return false;
  const options = { N: Number(n), r: Number(r), p: Number(p) };
  if (
    ![options.N, options.r, options.p].every((value) => Number.isSafeInteger(value) && value > 0)
  ) {
    return false;
  }
  const actual = await scrypt(pin, salt, options);
  return timingSafeEqual(actual, expected);
}
