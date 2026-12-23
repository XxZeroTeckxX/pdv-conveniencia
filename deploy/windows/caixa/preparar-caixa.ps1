<#
.SYNOPSIS
    Prepara o PC do caixa para o app do PDV Conveniência e, se pedido, roda o instalador.

.DESCRIPTION
    Rode no PC do caixa, SEM administrador, de dentro da pasta do kit (pen drive):
        powershell -ExecutionPolicy Bypass -File .\preparar-caixa.ps1 -Servidor PC-LOJA -IpReserva 192.168.10.9 -Instalar

    O que este script faz, em ordem:
      1. Confere o SHA-256 do instalador contra o arquivo .sha256 ao lado dele e mostra o
         hash, para comparar também com o informado por quem gerou a release. Se não
         bater, para sem mudar nada.
      2. Confere se o servidor responde pelo nome e pelo IP reservado (/api/health). Só
         informa: não muda nada na rede nem no firewall.
      3. Grava o endereço do servidor em %APPDATA%\PDV Conveniência\servidor.json, o
         arquivo que o app lê. Se já existir um diferente, guarda o anterior em
         servidor.json.anterior.
      4. Com -Instalar: abre o instalador (só para este usuário do Windows, sem
         administrador). Sem -Instalar: só mostra o próximo passo.

    Pode rodar mais de uma vez: se o endereço já está certo, nada é regravado.
    Para desfazer: desinstale o app em Configurações > Aplicativos > PDV Conveniência. O
    desinstalador mantém de propósito a pasta %APPDATA%\PDV Conveniência (com o
    servidor.json); apague-a à mão se não for mais usar o app neste PC.

.PARAMETER Servidor
    Nome do PC servidor na rede (ou um IP).

.PARAMETER IpReserva
    IP reservado do servidor no roteador, tentado primeiro; o nome fica para quando o IP não
    responde. Opcional, mas recomendado.

.PARAMETER Porta
    Porta do servidor. Padrão: 8470.

.PARAMETER Instalar
    Abre o instalador no fim.
#>
param(
    [Parameter(Mandatory = $true)] [string]$Servidor,
    [string]$IpReserva = '',
    [int]$Porta = 8470,
    [switch]$Instalar
)

$ErrorActionPreference = 'Stop'

function Write-Etapa([string]$Texto) { Write-Host ''; Write-Host "==> $Texto" -ForegroundColor Cyan }
function Write-Ok([string]$Texto) { Write-Host "    OK: $Texto" -ForegroundColor Green }
function Write-Aviso([string]$Texto) { Write-Host "    ATENÇÃO: $Texto" -ForegroundColor Yellow }

# Mesmas regras do app (apps/desktop/src/connection-config.ts): o que ele não aceitar,
# recusamos aqui, antes de gravar.
if ($Servidor -notmatch '^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$') {
    throw "Servidor inválido: '$Servidor'. Use o nome do PC servidor (ex.: SERVIDOR-LOJA) ou um IP."
}
$ipv4 = '^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$'
if ($IpReserva -ne '' -and $IpReserva -notmatch $ipv4) {
    throw "IpReserva inválido: '$IpReserva'. Use um IP como 192.168.0.50."
}
if ($Porta -lt 1 -or $Porta -gt 65535) { throw "Porta inválida: $Porta (de 1 a 65535)." }

# 1. Instalador --------------------------------------------------------------------------
Write-Etapa 'Conferindo o instalador (SHA-256)'
$instaladores = @(Get-ChildItem -Path $PSScriptRoot -Filter 'PDV-Conveniencia-Caixa-Setup-v*.exe')
if ($instaladores.Count -ne 1) {
    throw "Esperava 1 instalador PDV-Conveniencia-Caixa-Setup-v*.exe nesta pasta; achei $($instaladores.Count)."
}
$instalador = $instaladores[0]
$arquivoHash = "$($instalador.FullName).sha256"
if (-not (Test-Path -LiteralPath $arquivoHash)) { throw "Falta o arquivo $($instalador.Name).sha256 ao lado do instalador." }
$esperado = ((Get-Content -LiteralPath $arquivoHash -TotalCount 1) -split '\s+')[0].ToLowerInvariant()
$calculado = (Get-FileHash -LiteralPath $instalador.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
if ($calculado -ne $esperado) {
    throw ("PARE: o hash do instalador não bate (calculado $calculado, esperado $esperado). " +
        'O arquivo pode estar corrompido ou alterado: não instale e avise quem gerou a release.')
}
Write-Ok "$($instalador.Name)"
Write-Ok "SHA-256 $calculado"

# 2. Servidor ----------------------------------------------------------------------------
Write-Etapa "Procurando o servidor (porta $Porta)"
function Test-Servidor([string]$Endereco) {
    # Devolve uma descrição se o PDV respondeu nesse endereço; $null se não respondeu.
    try {
        $saude = Invoke-RestMethod -Uri "http://${Endereco}:$Porta/api/health" -TimeoutSec 5
        return "versão $($saude.version), ambiente $($saude.environment)"
    } catch {
        $resposta = $_.Exception.Response
        if ($null -ne $resposta -and [int]$resposta.StatusCode -eq 503) { return 'em manutenção (restauração de backup)' }
        return $null
    }
}
$enderecos = @($Servidor)
if ($IpReserva -ne '') { $enderecos += $IpReserva }
$algumRespondeu = $false
foreach ($endereco in $enderecos) {
    $resultado = Test-Servidor $endereco
    if ($null -eq $resultado) {
        Write-Aviso "${endereco}: não respondeu"
    } else {
        Write-Ok "${endereco}: respondeu ($resultado)"
        $algumRespondeu = $true
    }
}
if (-not $algumRespondeu) {
    Write-Aviso ('o servidor não respondeu. Confira se ele está ligado, se este PC está no cabo da ' +
        'mesma rede e o nome/IP acima. O endereço será gravado mesmo assim: o app tenta de novo sozinho.')
}

# 3. Endereço do servidor para o app -----------------------------------------------------
Write-Etapa 'Gravando o endereço do servidor para o app'
$pastaApp = Join-Path $env:APPDATA 'PDV Conveniência'
$arquivoConfig = Join-Path $pastaApp 'servidor.json'
$ipJson = 'null'
if ($IpReserva -ne '') { $ipJson = '"' + $IpReserva + '"' }
$novo = "{`n  `"servidor`": `"$Servidor`",`n  `"ipReserva`": $ipJson,`n  `"porta`": $Porta`n}`n"

$igual = $false
if (Test-Path -LiteralPath $arquivoConfig) {
    try {
        $atual = Get-Content -LiteralPath $arquivoConfig -Raw -Encoding UTF8 | ConvertFrom-Json
        $igual = ($atual.servidor -eq $Servidor) -and ("$($atual.ipReserva)" -eq $IpReserva) -and ($atual.porta -eq $Porta)
    } catch {
        $igual = $false
    }
}
if ($igual) {
    Write-Ok "já estava certo ($arquivoConfig)"
} else {
    New-Item -ItemType Directory -Force -Path $pastaApp | Out-Null
    if (Test-Path -LiteralPath $arquivoConfig) {
        Copy-Item -LiteralPath $arquivoConfig -Destination "$arquivoConfig.anterior" -Force
        Write-Ok 'o arquivo anterior ficou em servidor.json.anterior'
    }
    # UTF-8 sem BOM, como o próprio app grava.
    [System.IO.File]::WriteAllText($arquivoConfig, $novo, (New-Object System.Text.UTF8Encoding $false))
    Write-Ok "gravado em $arquivoConfig"
}

# 4. Instalação --------------------------------------------------------------------------
if ($Instalar) {
    Write-Etapa 'Abrindo o instalador'
    Write-Host '    Se aparecer "O Windows protegeu o computador", NÃO desligue a proteção: com o'
    Write-Host '    hash acima conferido, libere só este arquivo em "Mais informações" > "Executar assim mesmo".'
    Start-Process -FilePath $instalador.FullName
    Write-Ok 'o app abre sozinho no fim da instalação'
} else {
    Write-Host ''
    Write-Host "Próximo passo: rode o instalador $($instalador.Name) (ou este script com -Instalar)."
}
Write-Host ''
Write-Host 'Pronto.' -ForegroundColor Green
