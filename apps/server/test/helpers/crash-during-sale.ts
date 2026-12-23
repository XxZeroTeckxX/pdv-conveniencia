// Processo filho do teste "servidor encerrado à força no meio da venda".
// Abre o banco, arma uma função que encerra o próprio processo à força e a chama por um
// gatilho temporário antes de gravar o primeiro pagamento: venda, itens e baixa de estoque
// já foram escritos na transação, que nunca chega ao COMMIT.
//
//   node crash-during-sale.ts <pasta de dados> <pedido em JSON> <data e hora ISO>
import { openAppDatabase } from '../../src/db/open-app-database.ts';
import { finalizeSale, type SaleInput } from '../../src/sales/sales.ts';
import { testConfig } from './test-config.ts';

const [dataDir, request, at] = process.argv.slice(2);
if (dataDir === undefined || request === undefined || at === undefined) {
  console.error('Uso: node crash-during-sale.ts <pasta> <pedido> <data>');
  process.exit(2);
}
const { db } = openAppDatabase(testConfig(dataDir), '0.8.0');
db.function('encerrar_processo', () => {
  console.log('encerrando no meio da transação');
  process.kill(process.pid, 'SIGKILL');
  return null;
});
db.exec(
  'CREATE TEMP TRIGGER queda BEFORE INSERT ON sale_payments BEGIN SELECT encerrar_processo(); END',
);
finalizeSale(db, JSON.parse(request) as SaleInput, { userId: null, name: 'Ana' }, new Date(at));
console.log('chegou ao fim sem cair');
process.exit(3);
