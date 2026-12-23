// Inicialização automática do app do caixa com o Windows: o Electron grava um valor no
// "Run" do usuário (HKCU). O nome do valor é fixo e nosso, porque o desinstalador
// (build/instalador.nsh) apaga exatamente este nome. Mudou aqui, mude lá também:
// login-item.test.ts confere os dois.
export const LOGIN_ITEM_NAME = 'PDVConvenienciaCaixa';

/** Configuração passada a `app.setLoginItemSettings` na versão instalada. */
export function loginItemSettings(): { openAtLogin: true; name: string } {
  return { openAtLogin: true, name: LOGIN_ITEM_NAME };
}
