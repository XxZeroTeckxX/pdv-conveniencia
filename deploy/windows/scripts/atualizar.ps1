<#
.SYNOPSIS
    Atualiza o servidor do PDV Conveniência para a versão desta pasta de release.

.DESCRIPTION
    Rode como administrador, com a loja FECHADA, a partir da pasta da release NOVA:
        powershell -ExecutionPolicy Bypass -File .\scripts\atualizar.ps1

    O que acontece (tudo pelo deploy.mjs, testado):
      1. Confere o SHA-256 de cada arquivo da versão nova, antes de mexer em qualquer coisa.
      2. Copia a versão nova ao lado da atual (a atual continua lá).
      3. Para o serviço e faz o backup pré-atualização com a versão ATUAL.
      4. Ativa a versão nova e inicia o serviço (o servidor aplica as migrações do banco;
         se houver, faz antes mais um backup pré-atualização).
      5. Espera o servidor responder com a versão nova. Se não responder em 2 minutos, volta
         sozinho para a versão anterior e restaura o backup do passo 3.

    Rodar de novo com a mesma versão não muda nada (só garante o serviço rodando).

.PARAMETER SemPerguntar
    Não pede confirmação (para quem já conferiu tudo).
#>
param(
    [string]$PastaInstalacao = '',
    [string]$PastaDados = '',
    [switch]$SemPerguntar
)

. (Join-Path $PSScriptRoot 'comum.ps1')
if ($PastaInstalacao -eq '') { $PastaInstalacao = $PastaInstalacaoPadrao }
if ($PastaDados -eq '') { $PastaDados = $PastaDadosPadrao }
Assert-Administrador

Write-Etapa 'Conferindo o pacote novo'
Invoke-Deploy @('verificar-pacote')

if (-not $SemPerguntar) {
    Write-Host ''
    Write-Host 'Antes de atualizar: a loja está fechada e você exportou um backup?' -ForegroundColor Yellow
    $resposta = Read-Host 'Digite SIM para atualizar agora'
    if ($resposta -ne 'SIM') {
        Write-Host 'Nada foi feito.'
        exit 0
    }
}

# Instalações da 0.3.0 deixavam a pasta de dados herdar o acesso de qualquer usuário do
# Windows. Ajustar de novo não muda nada se já estiver certo.
Write-Etapa 'Conferindo as permissões da pasta de dados'
Set-PermissoesPastaDados -Pasta $PastaDados
Write-Ok "só o sistema, os administradores e o serviço acessam $PastaDados"
# A pasta do programa também: instalada fora do C:\Program Files, herdava escrita de
# qualquer usuário do Windows.
Write-Etapa 'Conferindo as permissões da pasta do programa'
Set-PermissoesPastaPrograma -Pasta $PastaInstalacao
Write-Ok "só o sistema e os administradores alteram $PastaInstalacao"

Write-Etapa 'Atualizando'
Invoke-Deploy @('atualizar', '--instalacao', $PastaInstalacao, '--dados', $PastaDados)

Write-Host ''
Write-Host 'Atualização concluída.' -ForegroundColor Green
