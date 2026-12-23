// Ao abrir, o app do caixa se registra para iniciar com o Windows (valor no "Run"
// do usuário). O desinstalador precisa apagar exatamente esse registro; senão o Windows
// continua tentando abrir, a cada login, um programa que não existe mais. Os dois lados
// usam o mesmo nome fixo, conferido aqui. O ensaio real (instalar, abrir, desinstalar e
// olhar o registro) foi feito à mão.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DESKTOP = join(import.meta.dirname, '..');
const NSIS_INCLUDE = 'build/instalador.nsh';
const RUN_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APPROVED_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';

describe('inicialização automática com o Windows', () => {
  it('o instalador inclui o script que limpa a inicialização na desinstalação', () => {
    const config = JSON.parse(readFileSync(join(DESKTOP, 'electron-builder.json'), 'utf8')) as {
      nsis: { include?: string };
    };
    expect(config.nsis.include).toBe(NSIS_INCLUDE);
    expect(existsSync(join(DESKTOP, NSIS_INCLUDE))).toBe(true);
  });

  it('o desinstalador apaga o nome que o app registra, e não numa atualização', async () => {
    const { LOGIN_ITEM_NAME, loginItemSettings } = await import('./login-item.ts');
    expect(loginItemSettings()).toEqual({ openAtLogin: true, name: LOGIN_ITEM_NAME });
    const script = readFileSync(join(DESKTOP, NSIS_INCLUDE), 'utf8');
    expect(script).toMatch(/!macro customUnInstall\s+\$\{ifNot\} \$\{isUpdated\}[\s\S]+!macroend/);
    expect(script).toContain(`DeleteRegValue HKCU "${RUN_KEY}" "${LOGIN_ITEM_NAME}"`);
    expect(script).toContain(`DeleteRegValue HKCU "${APPROVED_KEY}" "${LOGIN_ITEM_NAME}"`);
  });

  it('o app registra a inicialização com esse nome fixo', () => {
    const main = readFileSync(join(import.meta.dirname, 'main.ts'), 'utf8');
    expect(main).toContain('app.setLoginItemSettings(loginItemSettings())');
    expect(main).not.toMatch(/setLoginItemSettings\(\{/);
  });
});
