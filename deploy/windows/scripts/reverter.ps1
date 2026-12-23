<#
.SYNOPSIS
    Volta o servidor para a versão anterior à última atualização.

.DESCRIPTION
    Rode como administrador, com a loja FECHADA. Pode ser rodado da pasta de qualquer
    release, inclusive da versão atual em <PastaInstalacao>\current.

    O que acontece:
      1. Para o serviço.
      2. Aponta o programa para a versão anterior (que ficou instalada ao lado).
      3. Restaura o backup feito logo antes da última atualização.
      4. Inicia o serviço e confere se responde com a versão anterior.

    CUIDADO: vendas e cadastros feitos DEPOIS da última atualização são perdidos (ficam no
    backup de segurança que a restauração faz antes). Por isso é preciso -Confirmar.

.PARAMETER Confirmar
    Obrigatório para reverter de verdade. Sem ele, o script só explica o que faria.
#>
param(
    [string]$PastaInstalacao = '',
    [string]$PastaDados = '',
    [switch]$Confirmar
)

. (Join-Path $PSScriptRoot 'comum.ps1')
if ($PastaInstalacao -eq '') { $PastaInstalacao = $PastaInstalacaoPadrao }
if ($PastaDados -eq '') { $PastaDados = $PastaDadosPadrao }
Assert-Administrador

$argumentos = @('reverter', '--instalacao', $PastaInstalacao, '--dados', $PastaDados)
if ($Confirmar) { $argumentos += '--confirmar' }

Write-Etapa 'Revertendo a última atualização'
Invoke-Deploy $argumentos

Write-Host ''
Write-Host 'Reversão concluída.' -ForegroundColor Green
