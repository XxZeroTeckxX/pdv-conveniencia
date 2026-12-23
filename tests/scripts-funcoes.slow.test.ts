// Funções do comum.ps1 que protegem a instalação, rodadas de verdade no PowerShell 5.1 em
// pastas temporárias (sem administrador). Só no Windows.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const COMUM = join(import.meta.dirname, '..', 'deploy', 'windows', 'scripts', 'comum.ps1');

// Pastas temporárias de cada teste, apagadas no fim: nada fica espalhado no Temp.
const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** Roda `body` com o comum.ps1 carregado; devolve a saída ou "ERRO: <mensagem>". */
function runWithComum(body: string): string {
  const script =
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
    `try { . '${COMUM.replaceAll("'", "''")}'; ${body} } ` +
    "catch { Write-Output ('ERRO: ' + $_.Exception.Message) }";
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  return `${result.stdout}${result.stderr}`.trim();
}

const quote = (path: string): string => `'${path.replaceAll("'", "''")}'`;

/** SIDs com acesso à pasta ou arquivo, marcando os herdados com "(herdado)". */
function accessOf(path: string): string[] {
  const output = runWithComum(
    `(Get-Acl -LiteralPath ${quote(path)}).Access | ForEach-Object { ` +
      '$sid = $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value; ' +
      "if ($_.IsInherited) { $sid + ' (herdado)' } else { $sid } } | Sort-Object -Unique",
  );
  return output.split(/\r?\n/).filter((line) => line !== '');
}

const currentUserSid = (): string =>
  runWithComum('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');

const USERS = 'S-1-5-32-545';
const SYSTEM = 'S-1-5-18';
const ADMINISTRATORS = 'S-1-5-32-544';

describe.skipIf(process.platform !== 'win32')(
  'funções de proteção do comum.ps1',
  { timeout: 60_000 },
  () => {
    it('pasta de dados só para o sistema, os administradores e a conta do serviço', () => {
      // Pasta dentro do Temp do usuário: herda permissões, como a do C:\ProgramData herdaria.
      const dataDir = tempDir('pdv-permissoes-');
      mkdirSync(join(dataDir, 'backups'));
      writeFileSync(join(dataDir, 'backups', 'antigo.zip'), 'criado antes do ajuste');
      // No teste, a "conta do serviço" é o próprio usuário, e a troca de dono é pulada (sem
      // administrador não dá para passar a posse para os Administradores).
      const user = currentUserSid();
      expect(user).toMatch(/^S-1-5-21-/);

      const output = runWithComum(
        `Set-PermissoesPastaDados -Pasta ${quote(dataDir)} -Conta '*${user}' -Dono ''; 'OK'`,
      );
      expect(output).toBe('OK');

      // A pasta: nada herdado, só os três.
      expect(accessOf(dataDir)).toEqual([ADMINISTRATORS, SYSTEM, user].sort());
      // O que já existia dentro: só herda da pasta (nenhum "Usuários").
      const inside = accessOf(join(dataDir, 'backups', 'antigo.zip'));
      expect(inside.every((entry) => entry.endsWith('(herdado)'))).toBe(true);
      expect(inside.map((entry) => entry.replace(' (herdado)', '')).sort()).toEqual(
        [ADMINISTRATORS, SYSTEM, user].sort(),
      );
      expect(inside.join(' ')).not.toContain(USERS);
    });

    it('um passo do icacls que falha para o script (não é engolido)', () => {
      // Sem administrador, passar a posse para os Administradores falha. Com /C, o icacls
      // devolvia código 0 mesmo assim e a falha passava despercebida.
      const dataDir = tempDir('pdv-permissoes-');
      const user = currentUserSid();
      const output = runWithComum(
        `Set-PermissoesPastaDados -Pasta ${quote(dataDir)} -Conta '*${user}'; 'OK'`,
      );
      expect(output).toMatch(/^ERRO: icacls falhou ao trocar o dono/);
    });

    describe('antes de apagar a pasta do programa', () => {
      /** Pasta com cara de instalação do PDV: versions\, current e servico\. */
      function programDir(): string {
        const dir = tempDir('pdv-programa-');
        mkdirSync(join(dir, 'versions', 'v0.3.0'), { recursive: true });
        mkdirSync(join(dir, 'servico'));
        writeFileSync(join(dir, 'servico', 'PDVConveniencia.exe'), 'serviço');
        return dir;
      }
      const check = (program: string, data: string): string =>
        runWithComum(
          `Assert-PastaDoProgramaPodeSerApagada -PastaInstalacao ${quote(program)} ` +
            `-PastaDados ${quote(data)}; 'OK'`,
        );

      it('aceita a pasta do programa de verdade, com os dados em outro lugar', () => {
        const data = tempDir('pdv-dados-');
        expect(check(programDir(), data)).toBe('OK');
      });

      it('recusa quando os dados estão dentro da pasta do programa', () => {
        const program = programDir();
        const data = join(program, 'dados');
        mkdirSync(data);
        expect(check(program, data)).toMatch(/^ERRO: .*dados.*dentro/);
      });

      it('recusa quando a pasta do programa está dentro dos dados (ou é a mesma)', () => {
        const data = tempDir('pdv-dados-');
        expect(check(data, data)).toMatch(/^ERRO: /);
        const program = join(data, 'programa');
        mkdirSync(join(program, 'versions'), { recursive: true });
        mkdirSync(join(program, 'servico'));
        expect(check(program, data)).toMatch(/^ERRO: .*dentro/);
      });

      it('recusa uma pasta que não é a instalação do PDV', () => {
        const data = tempDir('pdv-dados-');
        const other = tempDir('pdv-outra-');
        writeFileSync(join(other, 'planilha.xlsx'), 'do usuário');
        expect(check(other, data)).toMatch(/^ERRO: .*não parece a pasta do programa/);
        // Mesmo com cara de instalação, um arquivo que não é do PDV impede de apagar.
        const mixed = programDir();
        writeFileSync(join(mixed, 'backup-importante.zip'), 'do usuário');
        expect(check(mixed, data)).toMatch(/^ERRO: .*backup-importante\.zip/);
      });

      it('recusa a raiz do disco e as pastas do sistema', () => {
        const data = tempDir('pdv-dados-');
        for (const folder of ['C:\\', 'C:\\Windows', 'C:\\Program Files', 'C:\\ProgramData']) {
          expect(check(folder, data)).toMatch(/^ERRO: /);
        }
      });
    });

    describe('desfazer e pasta do programa', () => {
      it('tirar a permissão da conta do serviço roda de novo mesmo com o serviço já removido', () => {
        const dir = tempDir('pdv-desfazer-');
        // Serviço que não existe nesta máquina: a SID sai do nome, como no PDVConveniencia
        // depois do sc delete.
        const sid = runWithComum("Get-SidDoServico -Nome 'PDVTesteInexistente'");
        expect(sid).toMatch(/^S-1-5-80-[\d-]+$/);
        // Permissão para a SID órfã (o icacls recusa SID sem nome; o .NET aceita).
        const grant = runWithComum(
          `$item = Get-Item -LiteralPath ${quote(dir)}; $acl = $item.GetAccessControl('Access'); ` +
            `$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(` +
            `(New-Object Security.Principal.SecurityIdentifier '${sid}'), 'ReadAndExecute', ` +
            `'ContainerInherit,ObjectInherit', 'None', 'Allow'))); $item.SetAccessControl($acl); 'OK'`,
        );
        expect(grant).toBe('OK');
        expect(accessOf(dir)).toContain(sid);
        const remove = `Remove-PermissaoServico -Pasta ${quote(dir)} -Nome 'PDVTesteInexistente'`;
        expect(runWithComum(`${remove}; 'OK'`)).toMatch(/OK$/);
        expect(accessOf(dir)).not.toContain(sid);
        // De novo, já sem a permissão: não para o script.
        expect(runWithComum(`${remove}; 'OK'`)).toMatch(/OK$/);
      });

      it('apagar a pasta do programa roda de novo depois de uma remoção pela metade', () => {
        const data = tempDir('pdv-dados-');
        const half = tempDir('pdv-metade-');
        mkdirSync(join(half, 'servico'));
        writeFileSync(join(half, 'servico', 'PDVConveniencia.exe'), 'serviço');
        expect(
          runWithComum(
            `Assert-PastaDoProgramaPodeSerApagada -PastaInstalacao ${quote(half)} -PastaDados ${quote(data)}; 'OK'`,
          ),
        ).toBe('OK');
      });

      it('pasta do programa fechada para escrita de usuários comuns, mesmo fora do Program Files', () => {
        const dir = tempDir('pdv-programa-');
        mkdirSync(join(dir, 'versions'));
        writeFileSync(join(dir, 'versions', 'main.mjs'), 'servidor');
        const user = currentUserSid();
        try {
          const output = runWithComum(
            `Set-PermissoesPastaPrograma -Pasta ${quote(dir)} -Conta '*${user}' -Dono ''; 'OK'`,
          );
          expect(output).toBe('OK');
          expect(accessOf(dir)).toEqual([ADMINISTRATORS, SYSTEM, USERS, user].sort());
          const rights = runWithComum(
            `(Get-Acl -LiteralPath ${quote(dir)}).Access | Where-Object { ` +
              "$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq '" +
              USERS +
              "' } | ForEach-Object { [string]$_.FileSystemRights }",
          );
          expect(rights).toBe('ReadAndExecute, Synchronize');
          // O que já existia dentro só herda da pasta.
          expect(accessOf(join(dir, 'versions', 'main.mjs'))).toEqual(
            [ADMINISTRATORS, SYSTEM, USERS, user].map((sid) => `${sid} (herdado)`).sort(),
          );
        } finally {
          // O usuário (dono) volta a ter controle total, para a pasta poder ser apagada.
          spawnSync('icacls.exe', [dir, '/grant', `*${user}:(OI)(CI)F`, '/T', '/Q'], {
            windowsHide: true,
          });
        }
      });
    });
  },
);
