// Aplicação HTTP: API em /api e, se houver interface compilada, os arquivos dela.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { LoginGuard } from '../auth/login-guard.ts';
import type { BackupService } from '../backups/backup-service.ts';
import type { Environment } from '../config.ts';
import type { DatabaseHandle } from '../db/database-handle.ts';
import { AppError } from '../errors.ts';
import { registerAccessControl } from './access.ts';
import { clockWarning, exportReminder, orNull, registerBackupRoutes } from './backup-routes.ts';
import { registerCashRoutes } from './cash-routes.ts';
import {
  isInstallAddress,
  registerCashierAppRoutes,
  type CashierApp,
} from './cashier-app-routes.ts';
import { registerProductRoutes } from './product-routes.ts';
import { registerPromotionRoutes } from './promotion-routes.ts';
import { registerReportRoutes } from './report-routes.ts';
import { registerSaleRoutes } from './sale-routes.ts';
import { registerSessionRoutes } from './session-routes.ts';
import { registerSettingsRoutes } from './settings-routes.ts';
import { registerStockRoutes } from './stock-routes.ts';
import { registerUserRoutes } from './user-routes.ts';

export const MAINTENANCE_MESSAGE = 'Restaurando backup. Aguarde alguns instantes.';

export interface AppOptions {
  database: DatabaseHandle;
  /** Restauração em andamento: toda a API responde 503 "em manutenção". */
  isInMaintenance?: () => boolean;
  environment: Environment;
  appVersion: string;
  schemaVersion: number;
  /** Pasta da interface compilada (`apps/web/dist`); `null` = só a API. */
  webDir: string | null;
  /** Instalador do app do caixa que veio na release; sem ele, /instalar só avisa. */
  cashierApp?: CashierApp | null;
  logger?: boolean;
  now?: () => Date;
  loginGuard?: LoginGuard;
  /** Serviço de backup (tela de Backups e lembrete de exportação). Sem ele, sem essas rotas. */
  backups?: BackupService;
  /** Último erro do backup automático, para mostrar na tela. */
  lastAutomaticError?: () => string | null;
}

/** Erros 4xx do próprio Fastify (JSON malformado, corpo grande demais etc.). */
const CLIENT_ERRORS: Readonly<Record<number, { code: string; message: string }>> = {
  413: { code: 'TOO_LARGE', message: 'Os dados enviados são grandes demais.' },
  415: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Formato de dados não aceito.' },
};

function isClientError(error: unknown): error is FastifyError & { statusCode: number } {
  const status = (error as Partial<FastifyError>).statusCode;
  return typeof status === 'number' && status >= 400 && status < 500;
}

export interface HealthResponse {
  status: 'ok';
  version: string;
  environment: Environment;
  schemaVersion: number;
  serverTime: string;
}

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

function errorBody(code: string, message: string, details?: Record<string, unknown>): ErrorBody {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const now = options.now ?? (() => new Date());
  const app = Fastify({
    logger: options.logger ?? false,
    // Um QR Code lido no lugar do código vai inteiro no endereço: só não é encontrado.
    routerOptions: { maxParamLength: 1000 },
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.status).send(errorBody(error.code, error.message, error.details));
    }
    if (isClientError(error)) {
      const known = CLIENT_ERRORS[error.statusCode] ?? {
        code: 'BAD_REQUEST',
        message: 'Requisição inválida.',
      };
      return reply.code(error.statusCode).send(errorBody(known.code, known.message));
    }
    app.log.error(error);
    return reply.code(500).send(errorBody('INTERNAL', 'Erro interno no servidor.'));
  });

  await app.register(fastifyCookie);

  // Durante uma restauração, nada da API mexe no banco: o caixa recebe 503 e avisa.
  const isInMaintenance = options.isInMaintenance ?? (() => false);
  app.addHook('onRequest', (request, reply, done) => {
    // Pela rota encontrada, não pelo texto cru: "/%61pi/..." acha a rota da API.
    const route = request.routeOptions.url ?? request.url;
    if (route.startsWith('/api') && isInMaintenance()) {
      void reply
        .code(503)
        .header('Retry-After', '5')
        .header('Cache-Control', 'no-store')
        .send(errorBody('MAINTENANCE', MAINTENANCE_MESSAGE));
      return;
    }
    done();
  });

  // O caixa confere a saúde a cada 2 s: só avisos e erros dessa rota vão para o log.
  app.get('/api/health', { logLevel: 'warn', config: { access: 'public' } }, (_request, reply) => {
    try {
      options.database.current.prepare('SELECT 1').get();
    } catch (error) {
      app.log.error(error);
      return reply
        .code(503)
        .send(errorBody('DB_UNAVAILABLE', 'O banco de dados não está respondendo.'));
    }
    const body: HealthResponse = {
      status: 'ok',
      version: options.appVersion,
      environment: options.environment,
      schemaVersion: options.schemaVersion,
      serverTime: now().toISOString(),
    };
    return reply.header('Cache-Control', 'no-store').send(body);
  });

  // Usuários, login e permissões. Toda rota da API diz quem pode usá-la.
  const deps = { database: options.database, now };
  registerAccessControl(app, deps);
  const backupDeps =
    options.backups === undefined
      ? null
      : {
          ...deps,
          backups: options.backups,
          lastAutomaticError: options.lastAutomaticError ?? (() => null),
        };
  // Um bloqueio só para o login e para a troca do próprio PIN.
  const loginGuard = options.loginGuard ?? new LoginGuard();
  registerSessionRoutes(app, {
    ...deps,
    loginGuard,
    // O lembrete de exportação só aparece para o administrador.
    ...(backupDeps === null
      ? {}
      : {
          adminExtras: (request) => ({
            exportReminder: orNull(request, () => exportReminder(backupDeps)),
            clockWarning: orNull(request, () => clockWarning(backupDeps)),
          }),
        }),
  });
  if (backupDeps !== null) registerBackupRoutes(app, backupDeps);
  registerUserRoutes(app, { ...deps, loginGuard });
  registerSettingsRoutes(app, deps);
  registerProductRoutes(app, deps);
  registerStockRoutes(app, deps);
  registerCashRoutes(app, deps);
  registerSaleRoutes(app, deps);
  registerPromotionRoutes(app, deps);
  registerReportRoutes(app, deps);
  registerCashierAppRoutes(app, options.cashierApp ?? null);

  const webDir = options.webDir;
  const hasWeb = webDir !== null && existsSync(join(webDir, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDir,
      // index.html nunca fica em cache: depois de uma atualização, a interface nova
      // aparece na hora. Os demais arquivos têm nome com hash e podem ficar em cache.
      setHeaders: (reply, path) => {
        if (path.endsWith('index.html')) reply.header('Cache-Control', 'no-cache');
      },
    });
  }

  app.setNotFoundHandler((request, reply) => {
    if (isInstallAddress(request.url)) return reply.redirect('/instalar');
    if (request.url.startsWith('/api/') || request.url === '/api' || !hasWeb) {
      return reply.code(404).send(errorBody('NOT_FOUND', 'Rota não encontrada.'));
    }
    // Rotas da interface (ex.: /produtos) são resolvidas pelo próprio React.
    return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
  });

  return app;
}
