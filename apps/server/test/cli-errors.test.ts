// Texto do erro na linha de comando: a dica do PowerShell de administrador só aqui.
import { describe, expect, it } from 'vitest';
import { cliErrorText } from '../src/cli-errors.ts';
import { AppError } from '../src/errors.ts';

const semPermissao = Object.assign(new Error('EACCES'), { code: 'EACCES' });

describe('erro na linha de comando', () => {
  it('sem permissão: diz para abrir o PowerShell como administrador', () => {
    const error = new AppError('CONFIG_UNREADABLE', 'Não deu para ler (sem permissão): X', {
      cause: semPermissao,
    });
    expect(cliErrorText(error)).toBe(
      'Erro: Não deu para ler (sem permissão): X\n' +
        'Abra o PowerShell como administrador e rode o comando de novo.',
    );
  });

  it('outros erros saem como estão; o banco danificado lembra a opção', () => {
    expect(cliErrorText(new AppError('X', 'Arquivo não encontrado: Y'))).toBe(
      'Erro: Arquivo não encontrado: Y',
    );
    expect(cliErrorText(new AppError('SAFETY_BACKUP_FAILED', 'Banco ruim.'))).toBe(
      'Erro: Banco ruim.\nNa linha de comando, a opção é --banco-danificado.',
    );
    expect(cliErrorText('texto')).toBe('Erro: texto');
  });
});
