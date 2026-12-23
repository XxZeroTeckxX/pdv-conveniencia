<#
.SYNOPSIS
    Valores e funções comuns aos scripts do PDV Conveniência.

.DESCRIPTION
    Não é para rodar sozinho: os outros scripts carregam este arquivo no começo.
    Feito para o Windows PowerShell 5.1 (o que já vem no Windows 10 e 11).
#>

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

# Nome do serviço e conta virtual de menor privilégio que roda o servidor.
$Script:NomeServico = 'PDVConveniencia'
$Script:ContaServico = 'NT SERVICE\PDVConveniencia'

# Grupo das regras de firewall criadas por estes scripts (para achar e remover depois).
$Script:GrupoFirewall = 'PDV Conveniencia'

# A pasta da release é a pasta acima de scripts\. O Node e o deploy.mjs vêm dentro dela.
$Script:PastaPacote = Split-Path -Parent $PSScriptRoot
$Script:NodeDoPacote = Join-Path $Script:PastaPacote 'node\node.exe'
$Script:DeployDoPacote = Join-Path $Script:PastaPacote 'app\server\deploy.mjs'

# Locais padrão da instalação (programa) e dos dados da produção.
$Script:PastaInstalacaoPadrao = Join-Path $env:ProgramFiles 'PDV-Conveniencia'
$Script:PastaDadosPadrao = Join-Path $env:ProgramData 'PDV-Conveniencia'

function Assert-Administrador {
    # Para no começo se o PowerShell não foi aberto como administrador.
    $identidade = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identidade)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Rode este script como administrador (botão direito no PowerShell > Executar como administrador).'
    }
}

function Write-Etapa([string]$Texto) {
    Write-Host ''
    Write-Host "==> $Texto" -ForegroundColor Cyan
}

function Write-Ok([string]$Texto) {
    Write-Host "    OK: $Texto" -ForegroundColor Green
}

function Write-Aviso([string]$Texto) {
    Write-Host "    ATENÇÃO: $Texto" -ForegroundColor Yellow
}

function Invoke-Deploy {
    # Roda um comando do deploy.mjs com o Node da própria release. Para se der erro.
    param([string[]]$Argumentos)
    & $Script:NodeDoPacote $Script:DeployDoPacote @Argumentos
    if ($LASTEXITCODE -ne 0) {
        throw "O passo '$($Argumentos[0])' falhou (código $LASTEXITCODE). Nada além do que foi mostrado acima foi feito."
    }
}

function Invoke-Sc {
    # Roda o sc.exe (configuração de serviços do Windows) e para se ele reclamar.
    param([string[]]$Argumentos)
    $saida = & sc.exe @Argumentos 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) {
        throw "sc.exe $($Argumentos -join ' ') falhou: $saida"
    }
}

function Get-PortaDoConfig([string]$PastaDados) {
    $arquivo = Join-Path $PastaDados 'config.json'
    $config = Get-Content -Raw -Encoding UTF8 $arquivo | ConvertFrom-Json
    return [int]$config.port
}

function Wait-Saude {
    # Espera o servidor responder em /api/health. Devolve a resposta, ou $null se o tempo acabar.
    param([int]$Porta, [int]$Segundos = 60)
    $limite = (Get-Date).AddSeconds($Segundos)
    while ((Get-Date) -lt $limite) {
        try {
            $resposta = Invoke-RestMethod -Uri "http://127.0.0.1:$Porta/api/health" -TimeoutSec 3
            if ($resposta.status -eq 'ok') { return $resposta }
        } catch {
            # Ainda subindo.
        }
        Start-Sleep -Seconds 2
    }
    return $null
}

function Set-PermissoesPastaDados {
    # Pasta de dados (banco, backups, logs) só para quem precisa: o sistema e os
    # administradores com controle total, e a conta do serviço podendo modificar.
    # Corta a herança do C:\ProgramData, que dá a qualquer usuário do Windows leitura em tudo
    # e o direito de criar arquivos (um backup falso, um pdv.lock, um histórico alterado).
    # Os SIDs valem em qualquer idioma do Windows: S-1-5-18 = SYSTEM,
    # S-1-5-32-544 = Administradores. Pode rodar mais de uma vez.
    # Sem /C de propósito: com /C, o icacls devolve código 0 mesmo quando falha.
    param([string]$Pasta, [string]$Conta = $Script:ContaServico, [string]$Dono = '*S-1-5-32-544')
    # Só nesta função: a mensagem de erro do icacls é capturada e entra no throw abaixo, em
    # vez de parar o script antes (no PowerShell 5.1, o 2>&1 vira erro com 'Stop').
    $ErrorActionPreference = 'Continue'
    # 1. A pasta: sem herança, só os três.
    $saida = & icacls.exe $Pasta /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "${Conta}:(OI)(CI)M" /Q 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw "icacls falhou ao ajustar as permissões de ${Pasta}: $saida" }
    # 2. O que já existe dentro passa a só herdar da pasta (tira permissões próprias antigas).
    $dentro = @(Get-ChildItem -LiteralPath $Pasta -Force)
    if ($dentro.Count -gt 0) {
        $saida = & icacls.exe (Join-Path $Pasta '*') /reset /T /Q 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) { throw "icacls falhou ao ajustar o conteúdo de ${Pasta}: $saida" }
    }
    # 3. Dono de tudo: os administradores. Quem criou um arquivo (o dono) sempre consegue
    #    mudar as permissões dele; assim, nenhum usuário comum fica dono de nada aqui.
    #    ($Dono vazio pula este passo: só serve ao teste, que roda sem administrador.)
    if ($Dono -ne '') {
        $saida = & icacls.exe $Pasta /setowner $Dono /T /Q 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) { throw "icacls falhou ao trocar o dono de ${Pasta}: $saida" }
    }
}

function Set-PermissoesPastaPrograma {
    # Pasta do programa: só o sistema e os administradores escrevem; os usuários e a
    # conta do serviço só leem e executam. Fora do C:\Program Files (ex.: D:\PDV), a raiz do
    # disco dá "Modificar" aos usuários autenticados, e qualquer conta do Windows trocaria o
    # node.exe, o main.mjs ou o serviço, que rodam com acesso total ao banco. Corta a herança,
    # como na pasta de dados. SIDs (valem em qualquer idioma): S-1-5-18 = SYSTEM,
    # S-1-5-32-544 = Administradores, S-1-5-32-545 = Usuários. Pode rodar mais de uma vez.
    # Sem /C de propósito: com /C, o icacls devolve código 0 mesmo quando falha.
    param([string]$Pasta, [string]$Conta = $Script:ContaServico, [string]$Dono = '*S-1-5-32-544')
    # Só nesta função: a mensagem do icacls entra no throw, em vez de parar o script antes.
    $ErrorActionPreference = 'Continue'
    $saida = & icacls.exe $Pasta /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' "${Conta}:(OI)(CI)RX" /Q 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) { throw "icacls falhou ao ajustar as permissões de ${Pasta}: $saida" }
    $dentro = @(Get-ChildItem -LiteralPath $Pasta -Force)
    if ($dentro.Count -gt 0) {
        $saida = & icacls.exe (Join-Path $Pasta '*') /reset /T /Q 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) { throw "icacls falhou ao ajustar o conteúdo de ${Pasta}: $saida" }
    }
    # ($Dono vazio pula este passo: só serve ao teste, que roda sem administrador.)
    if ($Dono -ne '') {
        $saida = & icacls.exe $Pasta /setowner $Dono /T /Q 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) { throw "icacls falhou ao trocar o dono de ${Pasta}: $saida" }
    }
}

function Get-SidDoServico {
    # SID da conta virtual do serviço (NT SERVICE\<nome>). O sc.exe calcula pelo nome, mesmo
    # com o serviço já removido: pela SID, a permissão sai também depois do sc delete.
    param([string]$Nome = $Script:NomeServico)
    $ErrorActionPreference = 'Continue'
    $saida = & sc.exe showsid $Nome 2>&1 | Out-String
    $achado = [regex]::Match($saida, 'S-1-5-80(-\d+){5}')
    if (-not $achado.Success) { throw "Não consegui a SID do serviço ${Nome}: $saida" }
    return $achado.Value
}

function Remove-PermissaoServico {
    # Tira da pasta a permissão da conta do serviço, pela SID: pelo nome, com o
    # serviço já removido, o icacls não acha a conta (nem pela SID, que fica sem nome) e a
    # permissão ficava órfã. Mexe só nas permissões (não no dono). Pode rodar mais de uma
    # vez. Devolve $true se deu certo.
    param([string]$Pasta, [string]$Nome = $Script:NomeServico)
    $sid = New-Object Security.Principal.SecurityIdentifier (Get-SidDoServico -Nome $Nome)
    try {
        $item = Get-Item -LiteralPath $Pasta -Force
        $acl = $item.GetAccessControl('Access')
        $acl.PurgeAccessRules($sid)
        $item.SetAccessControl($acl)
        return $true
    } catch {
        return $false
    }
}

function Assert-PastaDoProgramaPodeSerApagada {
    # Antes de apagar a pasta do programa. Só segue se for mesmo a instalação do PDV:
    # nada de raiz do disco ou pasta do sistema, nada que tenha os dados dentro (ou esteja
    # dentro deles) e só o que o instalador põe lá (versions, current e servico).
    param([string]$PastaInstalacao, [string]$PastaDados)
    $programa = [IO.Path]::GetFullPath($PastaInstalacao).TrimEnd('\')
    $dados = [IO.Path]::GetFullPath($PastaDados).TrimEnd('\')
    $sistema = @($env:SystemDrive, $env:SystemRoot, $env:ProgramFiles, ${env:ProgramFiles(x86)},
        $env:ProgramData, $env:USERPROFILE, $env:PUBLIC) |
        Where-Object { $_ } |
        ForEach-Object { [IO.Path]::GetFullPath($_ + '\').TrimEnd('\') }
    if ($programa.Length -le 3 -or ($sistema -contains $programa)) {
        throw "A pasta '$programa' é a raiz do disco ou uma pasta do sistema; nada foi apagado."
    }
    $p = $programa + '\'
    $d = $dados + '\'
    if ($d.StartsWith($p, [StringComparison]::OrdinalIgnoreCase) -or
        $p.StartsWith($d, [StringComparison]::OrdinalIgnoreCase)) {
        throw "A pasta de dados ($dados) está dentro da pasta do programa ($programa), ou o contrário; nada foi apagado."
    }
    $permitidos = @('versions', 'current', 'servico')
    $estranhos = @(Get-ChildItem -LiteralPath $programa -Force |
        Where-Object { $permitidos -notcontains $_.Name } |
        ForEach-Object { $_.Name })
    # Sem versions\ só vale se o que sobrou é do PDV: uma remoção que parou no meio (pasta
    # presa por um terminal aberto) precisa poder rodar de novo.
    $temVersions = Test-Path -LiteralPath (Join-Path $programa 'versions') -PathType Container
    if (-not $temVersions -and $estranhos.Count -gt 0) {
        throw "A pasta '$programa' não parece a pasta do programa do PDV (falta versions\); nada foi apagado."
    }
    if ($estranhos.Count -gt 0) {
        throw "A pasta '$programa' tem coisas que não são do PDV ($($estranhos -join ', ')); nada foi apagado. Confira e, se for o caso, apague à mão."
    }
}

function Get-PastaEstado([string]$PastaDados) {
    # Onde os scripts guardam o que fizeram (para o desfazer.ps1 saber o que voltar).
    $pasta = Join-Path $PastaDados 'instalacao'
    if (-not (Test-Path $pasta)) { New-Item -ItemType Directory -Path $pasta | Out-Null }
    return $pasta
}
