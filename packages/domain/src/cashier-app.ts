// Instalador do app do caixa: a ficha que o servidor oferece em /api/cashier-app e que
// o app confere antes de baixar e instalar. Aqui só o formato; a assinatura (Ed25519) é feita
// pela release e conferida pelo app.

export interface CashierAppManifest {
  /** Versão do instalador: a da release em que o app do caixa mudou pela última vez. */
  versao: string;
  /** Tamanho exato do instalador, em bytes. */
  tamanho: number;
  /** SHA-256 do instalador, em hexadecimal minúsculo. */
  sha256: string;
  /** Assinatura Ed25519 de `cashierAppSignedText`, em base64. */
  assinatura: string;
}

/** Maior instalador aceito: folga sobre os ~120 MB de hoje, sem deixar encher o disco. */
export const MAX_CASHIER_APP_BYTES = 400 * 1024 * 1024;

const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** 64 bytes em base64. */
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;

/** Lê a ficha; `null` se não estiver exatamente no formato. */
export function parseCashierAppManifest(raw: unknown): CashierAppManifest | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { versao, tamanho, sha256, assinatura } = raw as Record<string, unknown>;
  if (typeof versao !== 'string' || !VERSION.test(versao)) return null;
  if (typeof tamanho !== 'number' || !Number.isSafeInteger(tamanho)) return null;
  if (tamanho < 1 || tamanho > MAX_CASHIER_APP_BYTES) return null;
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return null;
  if (typeof assinatura !== 'string' || !SIGNATURE.test(assinatura)) return null;
  return { versao, tamanho, sha256, assinatura };
}

/**
 * O texto que é assinado. Leva a versão junto do hash: sem ela, alguém na rede poderia
 * oferecer um instalador nosso, antigo, como se fosse novo.
 */
export function cashierAppSignedText(manifest: Omit<CashierAppManifest, 'assinatura'>): string {
  return `pdv-conveniencia-caixa\n${manifest.versao}\n${String(manifest.tamanho)}\n${manifest.sha256}\n`;
}
