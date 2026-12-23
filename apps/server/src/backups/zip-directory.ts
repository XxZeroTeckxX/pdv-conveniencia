// A lista de arquivos de um .zip, que fica no fim dele (o "diretório central"), lida sem
// carregar nem descompactar o resto. Serve para saber se um .zip é uma cópia do PDV
// e para ler um arquivo pequeno de dentro dele, qualquer que seja o tamanho do .zip.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  /** 0 = sem compressão; 8 = deflate. */
  method: number;
  compressedBytes: number;
  headerOffset: number;
}

const END_SIGNATURE = 0x06054b50;
const END_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const ENTRY_SIGNATURE = 0x02014b50;
const ENTRY_BYTES = 46;
const LOCAL_SIGNATURE = 0x04034b50;
const LOCAL_BYTES = 30;
/** Uma cópia do PDV tem dois arquivos. Uma lista maior que isto não é uma. */
const MAX_DIRECTORY_BYTES = 1024 ** 2;

function readAt(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const bytes = readSync(fd, buffer, read, length - read, position + read);
    if (bytes === 0) break;
    read += bytes;
  }
  return buffer.subarray(0, read);
}

/** Os arquivos do .zip; `null` se não é um .zip inteiro (ou se a lista é grande demais). */
function entriesOf(fd: number): ZipEntry[] | null {
  const stats = fstatSync(fd);
  // No Windows, abrir uma pasta para leitura não dá erro: só ler dela daria.
  if (stats.isDirectory()) throw Object.assign(new Error('é uma pasta'), { code: 'EISDIR' });
  const { size } = stats;
  const tail = readAt(
    fd,
    Math.max(0, size - END_BYTES - MAX_COMMENT_BYTES),
    Math.min(size, END_BYTES + MAX_COMMENT_BYTES),
  );
  let end = tail.length - END_BYTES;
  while (end >= 0 && tail.readUInt32LE(end) !== END_SIGNATURE) end -= 1;
  if (end < 0) return null;
  const count = tail.readUInt16LE(end + 10);
  const directoryBytes = tail.readUInt32LE(end + 12);
  const directoryOffset = tail.readUInt32LE(end + 16);
  if (directoryBytes > MAX_DIRECTORY_BYTES || directoryOffset + directoryBytes > size) return null;

  const directory = readAt(fd, directoryOffset, directoryBytes);
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + ENTRY_BYTES > directory.length || directory.readUInt32LE(at) !== ENTRY_SIGNATURE) {
      return null;
    }
    const nameLength = directory.readUInt16LE(at + 28);
    const extraLength = directory.readUInt16LE(at + 30);
    const commentLength = directory.readUInt16LE(at + 32);
    entries.push({
      name: directory.toString('utf8', at + ENTRY_BYTES, at + ENTRY_BYTES + nameLength),
      method: directory.readUInt16LE(at + 10),
      compressedBytes: directory.readUInt32LE(at + 20),
      headerOffset: directory.readUInt32LE(at + 42),
    });
    at += ENTRY_BYTES + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Abre o arquivo só para esta leitura. Os erros de abrir e ler (EPERM, ENOENT) sobem. */
function withFile<T>(file: string, read: (fd: number) => T): T {
  const fd = openSync(file, 'r');
  try {
    return read(fd);
  } finally {
    closeSync(fd);
  }
}

export function zipEntries(file: string): ZipEntry[] | null {
  return withFile(file, entriesOf);
}

/** O conteúdo de um arquivo pequeno de dentro do .zip; `null` se não dá para ler. */
export function readZipEntry(file: string, entry: ZipEntry, maxBytes: number): Buffer | null {
  if (entry.compressedBytes > maxBytes) return null;
  return withFile(file, (fd) => {
    const header = readAt(fd, entry.headerOffset, LOCAL_BYTES);
    if (header.length < LOCAL_BYTES || header.readUInt32LE(0) !== LOCAL_SIGNATURE) return null;
    const start =
      entry.headerOffset + LOCAL_BYTES + header.readUInt16LE(26) + header.readUInt16LE(28);
    const data = readAt(fd, start, entry.compressedBytes);
    if (entry.method === 0) return data;
    if (entry.method !== 8) return null;
    try {
      return inflateRawSync(data, { maxOutputLength: maxBytes });
    } catch {
      return null;
    }
  });
}
