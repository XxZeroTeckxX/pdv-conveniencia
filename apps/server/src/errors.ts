/**
 * Erro com código estável (para a interface e os testes) e mensagem em português (para
 * quem lê o log ou a tela). `status` é o código HTTP quando o erro chega à API (padrão 400);
 * `details` vai junto na resposta quando a tela precisa de mais que a mensagem.
 */
export class AppError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: string,
    message: string,
    options?: ErrorOptions & { status?: number; details?: Record<string, unknown> },
  ) {
    super(message, options);
    this.name = 'AppError';
    this.code = code;
    this.status = options?.status ?? 400;
    this.details = options?.details;
  }
}

/** Erro de permissão do sistema de arquivos (EACCES, EPERM). */
export function isPermissionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'EACCES' || code === 'EPERM';
}

/**
 * Motivo legível de um erro ao ler um arquivo. Neutro: a mesma mensagem
 * chega à tela Backups e ao log do serviço; a dica do PowerShell de administrador fica só na
 * linha de comando (cli-errors.ts).
 */
export function fileReadReason(error: unknown): string {
  if (isPermissionError(error)) return 'sem permissão';
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'EBUSY') return 'em uso por outro programa';
  return typeof code === 'string' ? code : 'erro desconhecido';
}
