// Worker de mentira para o teste do Antes da resposta de verdade, manda uma mensagem
// que não é resposta, como o modo --watch do Node faz ao avisar os módulos carregados.
import { parentPort } from 'node:worker_threads';

parentPort?.once('message', (request) => {
  parentPort?.postMessage({ 'watch:import': ['file:///algum-modulo.ts'] });
  parentPort?.postMessage({ ok: true, manifest: { task: request.task } });
});
