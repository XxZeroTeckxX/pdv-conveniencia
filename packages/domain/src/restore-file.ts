// O arquivo escolhido em "Restaurar de um arquivo", conferido pelo tamanho e pelo começo dele.
// A tela confere antes de enviar, e o servidor, ao receber: um .zip errado de 1 GB (as fotos do
// celular) é recusado na hora, sem ser enviado nem descompactado.

/** Até 2 GiB: o banco de anos de loja cabe com folga. */
export const MAX_RESTORE_FILE_BYTES = 2 * 1024 ** 3;

/** Quantos bytes do começo do arquivo a conferência usa. */
export const RESTORE_HEAD_BYTES = 64;

/** Os dois arquivos de dentro de uma cópia do PDV. */
export const BACKUP_MANIFEST_NAME = 'manifest.json';
export const BACKUP_DATABASE_NAME = 'database.sqlite';

/** "PK\x03\x04": todo .zip com algo dentro começa assim. */
const ZIP_START = [0x50, 0x4b, 0x03, 0x04];
const NAME_LENGTH_AT = 26;
const NAME_AT = 30;

/** Nome do primeiro arquivo de um .zip; `null` se não é um .zip. */
function firstZipName(head: Uint8Array): string | null {
  if (head.length < NAME_AT || ZIP_START.some((byte, index) => head[index] !== byte)) return null;
  const length = (head[NAME_LENGTH_AT] ?? 0) + (head[NAME_LENGTH_AT + 1] ?? 0) * 256;
  return String.fromCharCode(...head.subarray(NAME_AT, NAME_AT + length));
}

/** O que há de errado com o arquivo; `null` quando pode ser uma cópia do PDV. */
export function restoreFileProblem(sizeBytes: number, head: Uint8Array): string | null {
  const first = firstZipName(head);
  if (first !== BACKUP_MANIFEST_NAME && first !== BACKUP_DATABASE_NAME) {
    return 'Este arquivo não é uma cópia do PDV. Escolha o .zip que você baixou na tela Backup.';
  }
  return sizeBytes > MAX_RESTORE_FILE_BYTES ? 'O arquivo é grande demais (máximo 2 GB).' : null;
}
