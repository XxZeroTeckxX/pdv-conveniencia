// Texto do erro que a linha de comando mostra. A dica do PowerShell de administrador fica
// aqui, e não na mensagem do erro, que também chega à tela Backups e ao log do serviço.
import { AppError, isPermissionError } from './errors.ts';

export function cliErrorText(error: unknown): string {
  let message = error instanceof Error ? error.message : String(error);
  if (error instanceof AppError && error.code === 'SAFETY_BACKUP_FAILED') {
    message += '\nNa linha de comando, a opção é --banco-danificado.';
  }
  if (error instanceof Error && isPermissionError(error.cause)) {
    message += '\nAbra o PowerShell como administrador e rode o comando de novo.';
  }
  return `Erro: ${message}`;
}
