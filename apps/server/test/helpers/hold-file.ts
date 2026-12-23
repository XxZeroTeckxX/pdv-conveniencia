import { spawn } from 'node:child_process';

/**
 * Outro programa com o arquivo aberto (antivírus, 7-Zip, cópia para a nuvem): dá para ler, mas não
 * para apagar nem renomear. O Node abre deixando apagar, por isso o PowerShell, sem janela.
 * Devolve a função que solta o arquivo.
 */
export async function holdFile(path: string): Promise<() => Promise<void>> {
  const script =
    `$f=[IO.File]::Open('${path.replaceAll("'", "''")}','Open','Read','ReadWrite'); ` +
    "[Console]::Out.WriteLine('preso'); [Console]::In.ReadLine() | Out-Null; $f.Close()";
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  await new Promise<void>((resolve, reject) => {
    holder.stdout.once('data', () => {
      resolve();
    });
    holder.once('exit', () => {
      reject(new Error(`Não consegui segurar ${path}`));
    });
  });
  return () =>
    new Promise((resolve) => {
      holder.once('exit', () => {
        resolve();
      });
      holder.stdin.end('\n');
    });
}
