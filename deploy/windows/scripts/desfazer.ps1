<#
.SYNOPSIS
    Desfaz o que instalar-servidor.ps1 e configurar-windows.ps1 fizeram. NUNCA apaga os dados.

.DESCRIPTION
    Rode como administrador, a partir da pasta da release:
        powershell -ExecutionPolicy Bypass -File .\scripts\desfazer.ps1

    O que este script faz:
      1. Para o serviço "PDVConveniencia" (encerramento limpo), tira as permissões da
         conta NT SERVICE\PDVConveniencia e remove o serviço.
      2. Remove as regras de firewall do grupo "PDV Conveniencia".
      3. Volta energia e Windows Update aos valores guardados por configurar-windows.ps1.
      4. Apaga a pasta do programa (a não ser com -ManterPrograma).

    O que este script NUNCA faz: apagar a pasta de dados (banco, backups, logs e
    config.json). Ela fica onde está; apague à mão só se tiver certeza, depois de exportar
    um backup.

    Pode rodar mais de uma vez: o que já foi desfeito é pulado.

    Antes de mexer em qualquer coisa, confere que a pasta do programa pode ser apagada: não
    é a raiz do disco nem uma pasta do sistema, não tem os dados dentro (nem está dentro
    deles) e só tem o que o instalador põe lá. Se algo não bater, para sem fazer nada.

.PARAMETER PastaInstalacao
    Padrão: a pasta anotada pelo instalador em <dados>\instalacao\estado.json; sem ela,
    C:\Program Files\PDV-Conveniencia

.PARAMETER PastaDados
    Padrão: C:\ProgramData\PDV-Conveniencia (só lida, nunca apagada)

.PARAMETER ManterPrograma
    Não apaga a pasta do programa.
#>
param(
    [string]$PastaInstalacao = '',
    [string]$PastaDados = '',
    [switch]$ManterPrograma
)

. (Join-Path $PSScriptRoot 'comum.ps1')
if ($PastaDados -eq '') { $PastaDados = $PastaDadosPadrao }
if ($PastaInstalacao -eq '') {
    # Sem parâmetro: a pasta que o instalador anotou (pode não ser a padrão).
    $PastaInstalacao = $PastaInstalacaoPadrao
    $arquivoEstado = Join-Path (Join-Path $PastaDados 'instalacao') 'estado.json'
    if (Test-Path -LiteralPath $arquivoEstado) {
        $estado = Get-Content -Raw -Encoding UTF8 -LiteralPath $arquivoEstado | ConvertFrom-Json
        if ($estado.pastaInstalacao) { $PastaInstalacao = [string]$estado.pastaInstalacao }
    }
}
Assert-Administrador

# 0. Conferência -------------------------------------------------------------------------
# Antes de tudo: se a pasta do programa não puder ser apagada com segurança, para
# aqui, sem ter mexido em nada.
if (-not $ManterPrograma -and (Test-Path -LiteralPath $PastaInstalacao)) {
    Write-Etapa 'Conferindo as pastas'
    Assert-PastaDoProgramaPodeSerApagada -PastaInstalacao $PastaInstalacao -PastaDados $PastaDados
    Write-Ok "programa em $PastaInstalacao; dados em $PastaDados (não serão apagados)"
}

# 1. Serviço e permissões -----------------------------------------------------------------
Write-Etapa 'Removendo o serviço e as permissões da conta do serviço'
$servico = Get-Service -Name $NomeServico -ErrorAction SilentlyContinue
if ($null -ne $servico -and $servico.Status -ne 'Stopped') {
    # O próprio serviço dá até 15 s para o servidor terminar as gravações.
    Stop-Service -Name $NomeServico -Force
    Write-Ok 'serviço parado'
}
# Tira as permissões pela SID da conta do serviço: vale também numa segunda
# execução, com o serviço já removido (pelo nome, a conta não existiria mais).
foreach ($pasta in @($PastaInstalacao, $PastaDados)) {
    if (Test-Path $pasta) {
        if (Remove-PermissaoServico -Pasta $pasta) {
            Write-Ok "permissão removida de $pasta"
        } else {
            Write-Aviso "não consegui tirar a permissão de $pasta"
        }
    }
}
if ($null -ne $servico) {
    Invoke-Sc @('delete', $NomeServico)
    Write-Ok 'serviço removido'
} else {
    Write-Ok 'não havia serviço instalado'
}

# 2. Firewall -----------------------------------------------------------------------------
Write-Etapa 'Removendo as regras de firewall'
$regras = @(Get-NetFirewallRule -Group $GrupoFirewall -ErrorAction SilentlyContinue)
if ($regras.Count -gt 0) {
    $regras | Remove-NetFirewallRule
    Write-Ok "$($regras.Count) regra(s) removida(s)"
} else {
    Write-Ok 'não havia regras'
}

# 3. Energia e Windows Update -------------------------------------------------------------
Write-Etapa 'Voltando energia e Windows Update ao que eram'
$ArquivoAnterior = Join-Path (Join-Path $PastaDados 'instalacao') 'windows-anterior.json'
if (Test-Path $ArquivoAnterior) {
    $anterior = Get-Content -Raw -Encoding UTF8 $ArquivoAnterior | ConvertFrom-Json
    powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP STANDBYIDLE $anterior.suspenderNaTomada
    powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP HIBERNATEIDLE $anterior.hibernarNaTomada
    powercfg /setactive SCHEME_CURRENT
    Write-Ok "energia: suspender após $($anterior.suspenderNaTomada) s, hibernar após $($anterior.hibernarNaTomada) s (0 = nunca)"

    $ChaveUpdate = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
    foreach ($propriedade in $anterior.windowsUpdate.PSObject.Properties) {
        if ($null -eq $propriedade.Value) {
            # O valor não existia antes: remove.
            Remove-ItemProperty -Path $ChaveUpdate -Name $propriedade.Name -ErrorAction SilentlyContinue
        } else {
            Set-ItemProperty -Path $ChaveUpdate -Name $propriedade.Name -Value ([int]$propriedade.Value) -Type DWord
        }
    }
    Write-Ok 'Windows Update: horário ativo como era antes'

    # Marca como restaurado, para não aplicar de novo numa segunda execução.
    Move-Item -Force $ArquivoAnterior ($ArquivoAnterior -replace '\.json$', '.restaurado.json')
} else {
    Write-Ok 'nada para voltar (configurar-windows.ps1 não foi rodado, ou já foi desfeito)'
}

# 4. Programa -----------------------------------------------------------------------------
Write-Etapa 'Removendo a pasta do programa'
if ($ManterPrograma) {
    Write-Ok "mantida a pedido: $PastaInstalacao"
} elseif (Test-Path $PastaInstalacao) {
    # A junção "current" é removida primeiro e sozinha (rmdir tira só o atalho), para nunca
    # seguir a junção ao apagar.
    $juncao = Join-Path $PastaInstalacao 'current'
    if (Test-Path $juncao) { cmd.exe /c rmdir "$juncao" | Out-Null }
    Remove-Item -Recurse -Force $PastaInstalacao
    Write-Ok "apagada: $PastaInstalacao"
} else {
    Write-Ok 'não havia pasta do programa'
}

Write-Host ''
Write-Host 'Desfeito.' -ForegroundColor Green
Write-Host "  Os dados continuam em $PastaDados (banco, backups, logs, config.json)." -ForegroundColor Yellow
