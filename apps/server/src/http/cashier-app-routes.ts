// App do caixa: a página /instalar, aberta no navegador do PC do caixa, o download do
// instalador e a ficha assinada que o app confere para se atualizar sozinho. Tudo sem login: o
// PC do caixa ainda não tem o sistema, e o instalador não guarda segredo nenhum.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { parseCashierAppManifest, type CashierAppManifest } from '@pdv/domain';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors.ts';

export const CASHIER_MANIFEST_FILE = 'caixa.json';
export const CASHIER_INSTALLER_FILE = 'instalador-do-caixa.exe';

export interface CashierApp {
  manifest: CashierAppManifest;
  /** Endereço deste servidor na rede da loja, gravado pela release (`http://IP:porta`). */
  address: string | null;
  installer: string;
}

const ADDRESS = /^http:\/\/[A-Za-z0-9.-]+:\d{1,5}$/;

/** O instalador que veio na release; `null` se não veio (desenvolvimento) ou está incompleto. */
export function loadCashierApp(dir: string | null): CashierApp | null {
  if (dir === null) return null;
  const installer = join(dir, CASHIER_INSTALLER_FILE);
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dir, CASHIER_MANIFEST_FILE), 'utf8'));
    const manifest = parseCashierAppManifest(raw);
    if (manifest === null) return null;
    if (!existsSync(installer) || statSync(installer).size !== manifest.tamanho) return null;
    const address = (raw as { endereco?: unknown }).endereco;
    return {
      manifest,
      address: typeof address === 'string' && ADDRESS.test(address) ? address : null,
      installer,
    };
  } catch {
    return null;
  }
}

const STYLE = `
:root { font: 18px/1.5 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif; color: #1c1a17; background: #f5f5f3; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
main { width: min(680px, 88vw); margin: 24px 0; padding: 32px 36px; background: #fff; border: 1px solid #e2e0db; border-radius: 18px; }
h1 { margin: 0 0 6px; font-size: 1.9rem; line-height: 1.15; letter-spacing: -0.01em; }
p { margin: 0 0 20px; }
.download { display: inline-block; padding: 14px 26px; background: #ffd21f; border-radius: 12px; color: #1c1a17; font-size: 1.15rem; font-weight: 650; text-decoration: none; }
.download:hover { background: #f5c800; }
.download:focus-visible { outline: 3px solid #1c1a17; outline-offset: 3px; }
h2 { margin: 30px 0 0; font-size: 1.1rem; }
ol { margin: 8px 0 20px; padding-left: 1.3em; }
li { margin-bottom: 10px; }
.soft { margin: 0; padding-top: 14px; border-top: 1px solid #e2e0db; color: #5d5a54; font-size: 0.86rem; }
`;

function page(body: string): string {
  return (
    '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>Instalar o app do caixa</title><style>${STYLE}</style></head>` +
    `<body><main>${body}</main></body></html>`
  );
}

function installPage(cashier: CashierApp | null): string {
  if (cashier === null) {
    return page(
      '<h1>Instalador não encontrado</h1>' +
        '<p>Este servidor não tem o instalador do app do caixa. Ele vem junto com a versão ' +
        'instalada na loja, a partir da 1.2.0.</p>',
    );
  }
  const { versao, tamanho } = cashier.manifest;
  const megabytes = String(Math.round(tamanho / 1024 / 1024));
  return page(
    '<h1>App do caixa</h1>' +
      '<p>Instale no computador em que as vendas são feitas.</p>' +
      '<a class="download" href="/instalar/app-do-caixa.exe">Baixar o app do caixa</a>' +
      '<h2>Depois de clicar</h2>' +
      '<ol>' +
      '<li><strong>O navegador avisou sobre o arquivo?</strong> Na lista de downloads (<strong>' +
      'Ctrl + J</strong>), passe o mouse nele, clique nos três pontos e em <strong>Manter' +
      '</strong>. Na janela que abrir, clique na setinha ao lado de <strong>Excluir</strong> e ' +
      'em <strong>Manter mesmo assim</strong>.</li>' +
      '<li>Abra o arquivo baixado.</li>' +
      '<li><strong>Apareceu "O Windows protegeu o computador"?</strong> Clique em <strong>Mais ' +
      'informações</strong> e em <strong>Executar assim mesmo</strong>.</li>' +
      '<li>O sistema abre sozinho e pede o PIN.</li>' +
      '</ol>' +
      '<p>Os avisos aparecem porque o instalador não tem certificado pago. Não desligue nenhuma ' +
      'proteção. Se o antivírus disser que é um vírus, pare e não instale.</p>' +
      '<p><strong>Precisa vender agora?</strong> O sistema também abre ' +
      '<a href="/">neste navegador</a>.</p>' +
      `<p class="soft">Versão ${versao}, ${megabytes} MB. É só desta vez: depois, o app se ` +
      'atualiza sozinho.</p>',
  );
}

/**
 * O endereço é digitado à mão no PC do caixa: com maiúscula ou barra no fim, ainda é ele. Sem
 * isto, abriria a tela do PIN, e a pessoa acharia que aquilo já é o app.
 */
export function isInstallAddress(url: string): boolean {
  return /^\/instalar\/*(?:\?.*)?$/i.test(url);
}

export function registerCashierAppRoutes(app: FastifyInstance, cashier: CashierApp | null): void {
  app.get('/api/cashier-app', { config: { access: 'public' } }, (_request, reply) => {
    if (cashier === null) {
      throw new AppError('NO_CASHIER_APP', 'Este servidor não tem o instalador do app do caixa.', {
        status: 404,
      });
    }
    return reply
      .header('Cache-Control', 'no-store')
      .send({ ...cashier.manifest, endereco: cashier.address });
  });

  app.get('/instalar', (_request, reply) =>
    reply
      .code(cashier === null ? 404 : 200)
      .header('Cache-Control', 'no-store')
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      .type('text/html; charset=utf-8')
      .send(installPage(cashier)),
  );

  // Para desligar, o Fastify espera as respostas abertas terminarem. Um download de 120 MB lento
  // ou pausado seguraria o serviço até o Windows encerrá-lo à força: os que estiverem no
  // meio são cortados. Quem baixava tenta de novo, o app sozinho e o navegador pelo botão.
  const downloads = new Set<ServerResponse>();
  app.addHook('preClose', (done) => {
    for (const response of downloads) response.destroy();
    done();
  });

  app.get('/instalar/app-do-caixa.exe', (_request, reply) => {
    if (cashier === null) return reply.redirect('/instalar');
    downloads.add(reply.raw);
    reply.raw.once('close', () => downloads.delete(reply.raw));
    const name = `PDV-Conveniencia-Caixa-Setup-v${cashier.manifest.versao}.exe`;
    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Length', cashier.manifest.tamanho)
      .header('Content-Disposition', `attachment; filename="${name}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .type('application/octet-stream')
      .send(createReadStream(cashier.installer));
  });
}
