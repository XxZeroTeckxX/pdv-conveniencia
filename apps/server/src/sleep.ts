/** Espera parada, sem devolver o controle: só para poucas tentativas curtas com arquivos. */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
