// Relatórios: lucro, vendas por período, mais vendidos, estoque,
// validade, margem e fechamentos de caixa. Só leitura; o administrador e os donos veem.
// A planilha CSV é montada na tela, a partir destas respostas.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_EXPIRY_ALERT_DAYS } from '@pdv/domain';
import { closingsReport } from '../reports/cash-report.ts';
import { requirePeriod } from '../reports/period.ts';
import { productProfits, profitReport } from '../reports/profit.ts';
import { salesByPeriod } from '../reports/sales-report.ts';
import { expiryReport, marginReport, stockValue } from '../reports/stock-report.ts';
import { readSettings } from '../settings/settings.ts';
import type { AccessDeps } from './access.ts';
import { isoDate, parseInput } from './validation.ts';

const periodQuery = z.object({ from: isoDate, to: isoDate });
const expiryQuery = z.object({
  days: z.coerce.number().int().min(0).max(MAX_EXPIRY_ALERT_DAYS).optional(),
});

export function registerReportRoutes(app: FastifyInstance, deps: AccessDeps): void {
  const db = () => deps.database.current;
  const user = { config: { access: 'user' as const } };
  const period = (query: unknown) => requirePeriod(parseInput(periodQuery, query));

  app.get('/api/reports/profit', user, (request) => profitReport(db(), period(request.query)));

  app.get('/api/reports/sales', user, (request) => salesByPeriod(db(), period(request.query)));

  app.get('/api/reports/products', user, (request) => {
    const range = period(request.query);
    return { period: range, products: productProfits(db(), range) };
  });

  app.get('/api/reports/stock', user, () => stockValue(db(), deps.now()));

  app.get('/api/reports/expiry', user, (request) => {
    const { days } = parseInput(expiryQuery, request.query);
    return expiryReport(db(), deps.now(), days ?? readSettings(db()).expiryAlertDays);
  });

  app.get('/api/reports/margins', user, () => ({ products: marginReport(db()) }));

  app.get('/api/reports/closings', user, (request) =>
    closingsReport(db(), period(request.query), deps.now()),
  );
}
