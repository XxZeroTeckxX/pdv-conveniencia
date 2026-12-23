// App do caixa: a versão instalada neste computador e o endereço da página /instalar.

/** O app se apresenta como "PDVCaixa/1.2.0" no fim do user agent; no navegador, `null`. */
export function installedAppVersion(userAgent: string): string | null {
  return / PDVCaixa\/(\d+\.\d+\.\d+)$/.exec(userAgent)?.[1] ?? null;
}

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** O endereço desta página, se servir para outro computador: "localhost" não leva a este. */
export function networkOrigin(pageOrigin: string): string | null {
  return LOCAL.has(new URL(pageOrigin).hostname) ? null : pageOrigin;
}

/**
 * Endereço para abrir no outro computador: o desta página, que com certeza funciona, mesmo que o
 * IP do servidor tenha mudado depois da release. No PC do servidor, aberto por
 * "localhost", o da rede da loja gravado na release.
 */
export function installAddress(storeAddress: string | null, pageOrigin: string): string | null {
  const origin = networkOrigin(pageOrigin) ?? storeAddress;
  return origin === null ? null : `${origin}/instalar`;
}
