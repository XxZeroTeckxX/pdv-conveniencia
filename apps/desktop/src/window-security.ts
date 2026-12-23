// Regras de segurança do app do caixa: sem Node na página,
// isolamento e sandbox ligados, sem DevTools na versão instalada, e só o endereço do
// servidor da loja (ou a tela local de sem conexão) pode ser aberto.

export interface SecureWebPreferences {
  nodeIntegration: false;
  nodeIntegrationInWorker: false;
  contextIsolation: true;
  sandbox: true;
  webSecurity: true;
  allowRunningInsecureContent: false;
  webviewTag: false;
  navigateOnDragDrop: false;
  spellcheck: false;
  devTools: boolean;
}

export function secureWebPreferences(isPackaged: boolean): SecureWebPreferences {
  return {
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    spellcheck: false,
    // DevTools só no desenvolvimento; nunca na versão instalada no caixa.
    devTools: !isPackaged,
  };
}

/**
 * Pode abrir esta URL? Só a origem exata do servidor encontrado, ou a tela de sem conexão
 * empacotada no app (qualquer parâmetro). Todo o resto é bloqueado.
 */
export function isAllowedUrl(
  url: string,
  serverOrigin: string | null,
  offlinePageUrl: string,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'file:') {
    return withoutQuery(parsed) === withoutQuery(new URL(offlinePageUrl));
  }
  // A URL deixa o nome do PC em minúsculas (PC-LOJA → pc-loja): compara normalizado.
  return serverOrigin !== null && parsed.origin === normalizeOrigin(serverOrigin);
}

/** "http://PC-LOJA:8470" → "http://pc-loja:8470" (como o navegador escreve a origem). */
export function normalizeOrigin(origin: string): string {
  return new URL(origin).origin;
}

function withoutQuery(url: URL): string {
  const copy = new URL(url.href);
  copy.search = '';
  copy.hash = '';
  return copy.href;
}
