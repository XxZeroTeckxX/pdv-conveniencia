// Dados de exemplo, só no ambiente de desenvolvimento.
// A lista de semeadores cresce com as fases. Usuários não entram: no DEV, o primeiro acesso
// pela tela cria o administrador, e PIN não fica escrito no código.
import type { ServerConfig } from '../config.ts';
import { seedSampleProducts } from '../products/sample-products.ts';
import { seedSampleSales } from '../sales/sample-sales.ts';
import { seedSampleStock } from '../stock/sample-stock.ts';
import { AppError } from '../errors.ts';
import { inTransaction, type Database } from './connection.ts';
import { environmentLabel, readDatabaseEnvironment } from './environment.ts';

export type Seeder = (db: Database) => void;

export const DEVELOPMENT_SEEDERS: readonly Seeder[] = [
  (db) => {
    seedSampleProducts(db);
  },
  (db) => {
    seedSampleStock(db);
  },
  (db) => {
    seedSampleSales(db);
  },
];

/**
 * Roda os semeadores numa transação. Exige as duas coisas: configuração de
 * desenvolvimento com seed liberado e banco criado no ambiente de desenvolvimento.
 */
export function runDevelopmentSeed(
  db: Database,
  config: ServerConfig,
  seeders: readonly Seeder[] = DEVELOPMENT_SEEDERS,
): number {
  if (config.environment !== 'development' || !config.allowSeed) {
    throw new AppError(
      'SEED_FORBIDDEN',
      `Dados de exemplo só no ambiente de desenvolvimento (configuração: ` +
        `${environmentLabel(config.environment)}).`,
    );
  }
  const databaseEnvironment = readDatabaseEnvironment(db);
  if (databaseEnvironment !== 'development') {
    throw new AppError(
      'SEED_FORBIDDEN',
      `Dados de exemplo só em banco de desenvolvimento (este banco: ` +
        `${environmentLabel(databaseEnvironment ?? 'desconhecido')}).`,
    );
  }
  inTransaction(db, () => {
    for (const seed of seeders) seed(db);
  });
  return seeders.length;
}
