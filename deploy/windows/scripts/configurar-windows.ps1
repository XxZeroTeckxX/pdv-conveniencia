<#
.SYNOPSIS
    Ajusta o Windows do PC servidor: sem suspensão e Windows Update fora do horário da loja.

.DESCRIPTION
    Rode como administrador, a partir da pasta da release:
        powershell -ExecutionPolicy Bypass -File .\scripts\configurar-windows.ps1

    O que este script faz:
      1. Guarda os valores atuais em <PastaDados>\instalacao\windows-anterior.json, só na
         primeira vez (rodar de novo não apaga os valores originais). O desfazer.ps1 volta
         exatamente a eles.
      2. Energia (plano atual, ligado na tomada): nunca suspender e nunca hibernar.
      3. Windows Update: horário ativo das 14:00 às 04:00. Assim ele só reinicia entre
         04:00 e 14:00, longe do horário da loja (18:00 às 02:00) e do backup das 03:00.
      4. Só informa (não muda nada): se o BitLocker pede PIN ao ligar, o PC não volta
         sozinho depois de uma queda de energia.

    O que este script NÃO faz: a opção da BIOS para o PC ligar sozinho quando a energia
    volta precisa ser conferida à mão.

.PARAMETER PastaDados
    Onde guardar os valores anteriores. Padrão: C:\ProgramData\PDV-Conveniencia
#>
param(
    [string]$PastaDados = ''
)

. (Join-Path $PSScriptRoot 'comum.ps1')
if ($PastaDados -eq '') { $PastaDados = $PastaDadosPadrao }
Assert-Administrador

$ChaveUpdate = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
$ValoresUpdate = @('ActiveHoursStart', 'ActiveHoursEnd', 'SmartActiveHoursState')
$ArquivoAnterior = Join-Path (Get-PastaEstado $PastaDados) 'windows-anterior.json'

function Get-SegundosNaTomada([string]$Configuracao) {
    # powercfg mostra o mínimo, o máximo, o passo e, por último, o valor atual na tomada (AC)
    # e na bateria (DC). Pegamos o penúltimo número hexadecimal: o da tomada, em segundos.
    $saida = powercfg /query SCHEME_CURRENT SUB_SLEEP $Configuracao | Out-String
    $numeros = @([regex]::Matches($saida, '0x[0-9a-fA-F]{8}') | ForEach-Object { $_.Value })
    if ($numeros.Count -lt 2) { throw "Não consegui ler $Configuracao no powercfg." }
    return [Convert]::ToInt64($numeros[$numeros.Count - 2], 16)
}

# 1. Guardar os valores atuais (só na primeira vez) ---------------------------------------
Write-Etapa 'Guardando a configuração atual do Windows'
if (Test-Path $ArquivoAnterior) {
    Write-Ok "valores originais já guardados em $ArquivoAnterior (mantidos)"
} else {
    $update = [ordered]@{}
    foreach ($nome in $ValoresUpdate) {
        $valor = $null
        if (Test-Path $ChaveUpdate) {
            $item = Get-ItemProperty -Path $ChaveUpdate -Name $nome -ErrorAction SilentlyContinue
            if ($null -ne $item) { $valor = $item.$nome }
        }
        $update[$nome] = $valor
    }
    $anterior = [ordered]@{
        guardadoEm         = (Get-Date).ToString('o')
        suspenderNaTomada  = Get-SegundosNaTomada 'STANDBYIDLE'
        hibernarNaTomada   = Get-SegundosNaTomada 'HIBERNATEIDLE'
        windowsUpdate      = $update
    }
    $anterior | ConvertTo-Json | Set-Content -Encoding UTF8 $ArquivoAnterior
    Write-Ok "guardado em $ArquivoAnterior"
}

# 2. Energia ------------------------------------------------------------------------------
Write-Etapa 'Energia: nunca suspender nem hibernar na tomada'
powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP STANDBYIDLE 0
powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP HIBERNATEIDLE 0
powercfg /setactive SCHEME_CURRENT
Write-Ok 'suspensão e hibernação desligadas (plano de energia atual, na tomada)'

# 3. Windows Update -----------------------------------------------------------------------
Write-Etapa 'Windows Update: horário ativo das 14:00 às 04:00'
if (-not (Test-Path $ChaveUpdate)) { New-Item -Path $ChaveUpdate -Force | Out-Null }
Set-ItemProperty -Path $ChaveUpdate -Name 'SmartActiveHoursState' -Value 0 -Type DWord
Set-ItemProperty -Path $ChaveUpdate -Name 'ActiveHoursStart' -Value 14 -Type DWord
Set-ItemProperty -Path $ChaveUpdate -Name 'ActiveHoursEnd' -Value 4 -Type DWord
Write-Ok 'horário ativo 14:00 às 04:00 (confira em Configurações > Windows Update > Opções avançadas)'

# 4. Conferências que dependem de você ----------------------------------------------------
Write-Etapa 'Conferindo o que pode impedir o PC de voltar sozinho'
try {
    $protetores = (Get-BitLockerVolume -MountPoint $env:SystemDrive).KeyProtector
    $comPin = @($protetores | Where-Object { $_.KeyProtectorType -like '*Pin*' })
    if ($comPin.Count -gt 0) {
        Write-Aviso 'o BitLocker pede PIN ao ligar: depois de uma queda de energia o PC fica parado esperando o PIN.'
    } else {
        Write-Ok 'o BitLocker não pede PIN ao ligar'
    }
} catch {
    Write-Ok 'BitLocker indisponível ou desligado neste PC'
}
Write-Aviso 'confira na BIOS a opção de ligar sozinho quando a energia volta ("Restore on AC Power Loss" = Power On).'

Write-Host ''
Write-Host 'Configuração do Windows concluída. Para voltar ao que era: desfazer.ps1' -ForegroundColor Green
