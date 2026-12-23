// Dependências binárias da release, com versão fixa, endereço oficial e o SHA-256 que a
// própria fonte publica. Mudar qualquer valor aqui exige nova decisão.

export interface BinaryDependency {
  name: string;
  version: string;
  fileName: string;
  url: string;
  /** SHA-256 publicado pela fonte, copiado do arquivo de checksums abaixo. */
  sha256: string;
  /** Arquivo de checksums publicado pela fonte, conferido de novo a cada download. */
  checksumsUrl: string;
}

export const NODE_RUNTIME: BinaryDependency = {
  name: 'Node.js portátil para Windows x64',
  version: '26.13.0',
  fileName: 'node-v26.13.0-win-x64.zip',
  url: 'https://nodejs.org/dist/v26.13.0/node-v26.13.0-win-x64.zip',
  sha256: 'dcc60d59a0746999f99064a01c020445d54d84228c691cdbf25b49ac3b59150a',
  checksumsUrl: 'https://nodejs.org/dist/v26.13.0/SHASUMS256.txt',
};
