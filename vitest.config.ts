import { constants, setPriority } from 'node:os';
import { defineConfig } from 'vitest/config';

// Os testes rodam com prioridade baixa e poucos processos, para não disputar a máquina com
// quem está usando o computador.
setPriority(constants.priority.PRIORITY_LOW);

export default defineConfig({
  test: {
    include: ['**/*.test.ts', '**/*.test.tsx'],
    exclude: ['**/node_modules/**', '**/dist/**', '.data/**'],
    maxWorkers: 4,
    // Os testes de backup e de banco montam e conferem arquivos de verdade: levam 1 a 2 s,
    // mas passam de 5 s (o padrão) com a máquina ocupada. O limite só pesa se um teste travar.
    testTimeout: 20_000,
  },
});
