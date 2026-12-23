// Os scripts .ps1 só podem ser rodados de verdade como administrador, no PC servidor. Aqui
// conferimos o que dá para conferir sem isso: sintaxe (parser do próprio PowerShell),
// codificação para o Windows PowerShell 5.1, comentários e as condições do usuário.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPTS_DIR = join(import.meta.dirname, '..', 'deploy', 'windows', 'scripts');
const scripts = readdirSync(SCRIPTS_DIR).filter((name) => name.endsWith('.ps1'));
const read = (name: string): string => readFileSync(join(SCRIPTS_DIR, name), 'utf8');
// O script do kit do caixa (roda no PC do caixa, sem administrador) segue as mesmas regras.
const CAIXA_SCRIPT = join(
  import.meta.dirname,
  '..',
  'deploy',
  'windows',
  'caixa',
  'preparar-caixa.ps1',
);
const allScripts = [...scripts.map((name) => join(SCRIPTS_DIR, name)), CAIXA_SCRIPT].map(
  (file) => [basename(file), file] as const,
);

describe('scripts do Windows', () => {
  it('existem os scripts combinados', () => {
    expect(scripts.sort()).toEqual([
      'atualizar.ps1',
      'comum.ps1',
      'configurar-windows.ps1',
      'desfazer.ps1',
      'instalar-servidor.ps1',
      'reverter.ps1',
    ]);
  });

  it.each(allScripts)(
    '%s começa com BOM UTF-8 (o PowerShell 5.1 lê acentos certo)',
    (_name, file) => {
      const bytes = readFileSync(file);
      expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    },
  );

  it.each(allScripts)('%s tem cabeçalho de ajuda (.SYNOPSIS e .DESCRIPTION)', (_name, file) => {
    expect(readFileSync(file, 'utf8')).toMatch(/\.SYNOPSIS[\s\S]+\.DESCRIPTION/);
  });

  it.skipIf(process.platform !== 'win32')('o PowerShell não acha erro de sintaxe', () => {
    const files = allScripts.map(([, file]) => file.replaceAll("'", "''"));
    const command =
      `$erros = 0; foreach ($f in @('${files.join("','")}')) { ` +
      '$e = $null; $t = $null; ' +
      '[System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$t, [ref]$e) | Out-Null; ' +
      'foreach ($x in $e) { Write-Output ("{0}:{1} {2}" -f $f, $x.Extent.StartLineNumber, $x.Message); $erros++ } }; ' +
      'exit $erros';
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      {
        encoding: 'utf8',
      },
    );
    expect(result.stdout.trim()).toBe('');
    expect(result.status).toBe(0);
  });

  it.skipIf(process.platform !== 'win32')(
    'nenhum texto vai para a tela com {0} no lugar do valor',
    () => {
      // `Funcao ("... {0}") -f $x`: o -f vira argumento da função, e o texto sai sem formatar.
      const files = allScripts.map(([, file]) => file.replaceAll("'", "''"));
      const command =
        `foreach ($f in @('${files.join("','")}')) { $e = $null; $t = $null; ` +
        '$ast = [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$t, [ref]$e); ' +
        '$ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandParameterAst] ' +
        "-and $n.ParameterName -eq 'f' }, $true) | " +
        'ForEach-Object { Write-Output ("{0}:{1}" -f (Split-Path $f -Leaf), $_.Extent.StartLineNumber) } }';
      const result = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        { encoding: 'utf8', windowsHide: true },
      );
      expect(result.stderr).toBe('');
      expect(result.stdout.trim()).toBe('');
    },
  );

  it('firewall só para a rede local, nunca para a internet', () => {
    const install = read('instalar-servidor.ps1');
    expect(install).toMatch(/New-NetFirewallRule[\s\S]+-RemoteAddress LocalSubnet/);
    expect(install).not.toMatch(/-RemoteAddress Any|-Profile [^\n]*Public/);
  });

  it('serviço com a conta virtual de menor privilégio e escrita só na pasta de dados', () => {
    expect(read('comum.ps1')).toContain("$Script:ContaServico = 'NT SERVICE\\PDVConveniencia'");
    const install = read('instalar-servidor.ps1');
    expect(install).toContain("Invoke-Sc @('config', $NomeServico, 'obj=', $ContaServico)");
    // Programa: só leitura para o serviço e os usuários, também fora do Program Files.
    expect(install).toContain('Set-PermissoesPastaPrograma -Pasta $PastaInstalacao');
    expect(read('atualizar.ps1')).toContain('Set-PermissoesPastaPrograma -Pasta $PastaInstalacao');
    // Pasta de dados fechada para usuários comuns, na instalação e na atualização.
    expect(install).toContain('Set-PermissoesPastaDados -Pasta $PastaDados');
    const update = read('atualizar.ps1');
    expect(update.indexOf('Set-PermissoesPastaDados -Pasta $PastaDados')).toBeGreaterThan(-1);
    expect(update.indexOf('Set-PermissoesPastaDados')).toBeLessThan(update.indexOf("'atualizar'"));
    expect(read('comum.ps1')).toMatch(/\/inheritance:r \/grant:r '\*S-1-5-18:\(OI\)\(CI\)F'/);
    // Nenhum icacls com /C nos scripts de instalação: com ele, a falha volta com código 0.
    expect(install).not.toMatch(/icacls[^\n]*\/C\b/);
    expect(read('comum.ps1')).not.toMatch(/icacls[^\n]*\/C\b/);
    expect(install).toMatch(/StartupType Automatic/);
    expect(install).toMatch(/'failure', \$NomeServico/);
  });

  it('o desfazer remove serviço, permissões e firewall, restaura o Windows e nunca apaga os dados', () => {
    const undo = read('desfazer.ps1');
    expect(undo).toContain("Invoke-Sc @('delete', $NomeServico)");
    // Pela SID: vale numa segunda execução, com o serviço já removido.
    expect(undo).toContain('Remove-PermissaoServico -Pasta $pasta');
    expect(undo).toContain('Remove-NetFirewallRule');
    expect(undo).toContain('windows-anterior.json');
    expect(undo).not.toMatch(/Remove-Item[^\n]*\$PastaDados/);
    // Antes de mexer em qualquer coisa, confere que a pasta do programa pode ser apagada
    // sem levar os dados junto; sem parâmetros, usa as pastas do estado.json.
    const guard = undo.indexOf('Assert-PastaDoProgramaPodeSerApagada');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(undo.indexOf('Stop-Service'));
    expect(guard).toBeLessThan(undo.indexOf('Remove-Item -Recurse'));
    expect(undo).toContain('estado.json');
  });

  it('o configurar-windows guarda os valores originais antes de mudar e não os sobrescreve', () => {
    const configure = read('configurar-windows.ps1');
    expect(configure.indexOf('windows-anterior.json')).toBeLessThan(
      configure.indexOf('powercfg /setacvalueindex'),
    );
    expect(configure).toContain('if (Test-Path $ArquivoAnterior)');
  });
});
