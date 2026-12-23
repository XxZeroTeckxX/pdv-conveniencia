// Códigos dos produtos: código de barras (GTIN) ou código interno livre.
// O mesmo campo do caixa recebe os dois, então o tipo sai do próprio código.

export type CodeKind = 'barcode' | 'internal';

export const CODE_MAX_LENGTH = 20;
const ALLOWED = /^[A-Z0-9][A-Z0-9-]*$/;
const BARCODE = /^\d{8,14}$/;
const GTIN_LENGTHS = new Set([8, 12, 13, 14]);

/** Maiúsculas, sem acento e sem espaços: "pão 1" → "PAO1". */
export function normalizeCode(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

/**
 * Confere o dígito verificador de um GTIN (EAN-8, UPC-A, EAN-13, GTIN-14): soma dos dígitos
 * da direita para a esquerda (sem o verificador) com pesos 3, 1, 3, 1…; o verificador
 * completa a soma até a próxima dezena.
 */
export function isValidGtin(code: string): boolean {
  if (!/^\d+$/.test(code) || !GTIN_LENGTHS.has(code.length)) return false;
  // Só dígitos ASCII chegam aqui, então cada caractere é um dígito.
  const last = code.length - 1;
  let sum = 0;
  for (let index = last - 1; index >= 0; index -= 1) {
    sum += Number(code.charAt(index)) * ((last - 1 - index) % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === Number(code.charAt(last));
}

export type CodeCheck =
  | {
      ok: true;
      code: string;
      kind: CodeKind;
      /** Código de barras fora do padrão: salvar só depois de a pessoa confirmar. */
      warning: string | null;
    }
  | { ok: false; message: string };

/**
 * Normaliza e classifica: só números, de 8 a 14 dígitos, é código de barras (e tem o
 * tamanho e o dígito verificador conferidos); o resto é código interno (letras, números e
 * hífen, até 20 caracteres).
 */
export function checkCode(raw: string): CodeCheck {
  const code = normalizeCode(raw);
  if (code === '') return { ok: false, message: 'Informe o código.' };
  if (code.length > CODE_MAX_LENGTH) {
    return {
      ok: false,
      message: `O código tem no máximo ${String(CODE_MAX_LENGTH)} caracteres.`,
    };
  }
  if (!ALLOWED.test(code)) {
    return { ok: false, message: 'Use só letras, números e hífen no código.' };
  }
  if (!BARCODE.test(code)) return { ok: true, code, kind: 'internal', warning: null };
  let warning: string | null = null;
  if (!GTIN_LENGTHS.has(code.length)) {
    warning = `Código de barras com ${String(code.length)} dígitos: os padrões têm 8, 12, 13 ou 14. Confira o código.`;
  } else if (!isValidGtin(code)) {
    warning = 'O dígito verificador do código de barras não confere. Confira o código.';
  }
  return { ok: true, code, kind: 'barcode', warning };
}
