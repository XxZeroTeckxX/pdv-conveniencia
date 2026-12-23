<#
.SYNOPSIS
    Instala o servidor do PDV Conveniência como serviço do Windows.

.DESCRIPTION
    Rode como administrador, a partir da pasta da release extraída:
        powershell -ExecutionPolicy Bypass -File .\scripts\instalar-servidor.ps1

    O que este script faz, em ordem:
      1. Confere o SHA-256 de cada arquivo da release.
      2. Copia o programa para <PastaInstalacao>\versions\vX e cria a junção "current".
         Cria <PastaDados>\config.json de produção, só se ainda não existir.
      3. Cria (ou acerta) o serviço "PDVConveniencia": início automático (antes do login),
         conta virtual NT SERVICE\PDVConveniencia e recuperação (reinicia após falha).
      4. Permissões: a conta do serviço só LÊ a pasta do programa e só ESCREVE na pasta
         de dados.
      5. Firewall: libera a porta do servidor só para a rede local (sub-rede), nunca para
         a internet.
      6. Inicia o serviço e confere se o servidor responde.

    Pode rodar mais de uma vez: o que já está certo fica como está; o config.json e os
    dados nunca são apagados nem sobrescritos.
    Para desfazer tudo: desfazer.ps1.

.PARAMETER PastaInstalacao
    Onde fica o programa. Padrão: C:\Program Files\PDV-Conveniencia

.PARAMETER PastaDados
    Onde ficam banco, backups, logs e config.json. Padrão: C:\ProgramData\PDV-Conveniencia
#>
param(
    [string]$PastaInstalacao = '',
    [string]$PastaDados = ''
)

. (Join-Path $PSScriptRoot 'comum.ps1')
if ($PastaInstalacao -eq '') { $PastaInstalacao = $PastaInstalacaoPadrao }
if ($PastaDados -eq '') { $PastaDados = $PastaDadosPadrao }
Assert-Administrador

# 1. Pacote ------------------------------------------------------------------------------
Write-Etapa 'Conferindo o pacote (SHA-256 de cada arquivo)'
Invoke-Deploy @('verificar-pacote')

# 2. Arquivos e configuração -------------------------------------------------------------
Write-Etapa 'Copiando o programa e preparando a pasta de dados'
$json = & $NodeDoPacote $DeployDoPacote instalar-arquivos --instalacao $PastaInstalacao --dados $PastaDados
if ($LASTEXITCODE -ne 0) { throw 'A cópia dos arquivos falhou; veja a mensagem acima.' }
$resultado = $json | ConvertFrom-Json
if ($resultado.alreadyInstalled) {
    Write-Ok "versão $($resultado.version) já estava instalada"
} else {
    Write-Ok "versão $($resultado.version) copiada para $($resultado.versionDir)"
}
if ($resultado.createdConfig) {
    Write-Ok "config.json de produção criado em $($resultado.configFile)"
} else {
    Write-Ok "config.json existente mantido ($($resultado.configFile))"
}
New-Item -ItemType Directory -Force -Path (Join-Path $PastaDados 'logs') | Out-Null

# 3. Serviço -----------------------------------------------------------------------------
Write-Etapa 'Configurando o serviço do Windows'
$exe = Join-Path $PastaInstalacao 'servico\PDVConveniencia.exe'
$node = Join-Path $PastaInstalacao 'current\node\node.exe'
$main = Join-Path $PastaInstalacao 'current\app\server\main.mjs'
$config = Join-Path $PastaDados 'config.json'
$logs = Join-Path $PastaDados 'logs'
$comando = '"{0}" --node "{1}" --main "{2}" --config "{3}" --logs "{4}"' -f $exe, $node, $main, $config, $logs

$existente = Get-CimInstance -ClassName Win32_Service -Filter "Name='$NomeServico'"
if ($null -ne $existente -and $existente.PathName -ne $comando) {
    # Caminhos mudaram (outra pasta de instalação/dados): recria o serviço com os novos.
    Write-Aviso 'o serviço existia com outros caminhos; recriando'
    if ($existente.State -ne 'Stopped') { Stop-Service -Name $NomeServico -Force }
    Invoke-Sc @('delete', $NomeServico)
    Start-Sleep -Seconds 2
    $existente = $null
}
if ($null -eq $existente) {
    New-Service -Name $NomeServico `
        -BinaryPathName $comando `
        -DisplayName 'PDV Conveniência (servidor)' `
        -Description 'Servidor do PDV Conveniência: banco de dados, API e backups automáticos.' `
        -StartupType Automatic | Out-Null
    Write-Ok 'serviço criado'
} else {
    Set-Service -Name $NomeServico -StartupType Automatic
    Write-Ok 'serviço já existia com os mesmos caminhos'
}
# Conta virtual: identidade própria do serviço, sem senha e sem privilégios de administrador.
Invoke-Sc @('config', $NomeServico, 'obj=', $ContaServico)
Invoke-Sc @('sidtype', $NomeServico, 'unrestricted')
# Recuperação: se o serviço cair, o Windows reinicia em 5 s, 5 s e 10 s (zera em 1 dia).
Invoke-Sc @('failure', $NomeServico, 'reset=', '86400', 'actions=', 'restart/5000/restart/5000/restart/10000')
# Vale também quando o serviço para com erro, não só quando trava.
Invoke-Sc @('failureflag', $NomeServico, '1')
Write-Ok "início automático, conta $ContaServico, recuperação configurada"

# 4. Permissões --------------------------------------------------------------------------
Write-Etapa 'Ajustando permissões da conta do serviço'
# Programa: o serviço e os usuários só leem e executam; só o sistema e os administradores
# escrevem, mesmo fora do C:\Program Files.
Set-PermissoesPastaPrograma -Pasta $PastaInstalacao
# Dados: modificar (banco, backups, logs). É a única pasta onde o serviço escreve. Fora ele,
# só o sistema e os administradores: a pasta deixa de herdar o acesso de qualquer usuário
# que o C:\ProgramData dá.
Set-PermissoesPastaDados -Pasta $PastaDados
Write-Ok "leitura em $PastaInstalacao; escrita só em $PastaDados (fechada para usuários comuns)"

# 5. Firewall ----------------------------------------------------------------------------
Write-Etapa 'Liberando a porta do servidor só para a rede local'
$porta = Get-PortaDoConfig $PastaDados
Get-NetFirewallRule -Group $GrupoFirewall -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Group $GrupoFirewall `
    -DisplayName "PDV Conveniência - servidor (porta $porta, só rede local)" `
    -Description 'Permite que o PC do caixa acesse o servidor do PDV. Só vale para a sub-rede local.' `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort $porta `
    -RemoteAddress LocalSubnet -Profile Private, Domain | Out-Null
Write-Ok "porta TCP $porta liberada só para a sub-rede local (perfis Particular e Domínio)"
$publicas = @(Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Public' })
foreach ($rede in $publicas) {
    Write-Aviso ("a rede '$($rede.Name)' está como Pública, e a regra não vale nela. Se for a rede da " +
        "loja, mude para Particular em Configurações > Rede e Internet, ou rode (como administrador): " +
        "Set-NetConnectionProfile -InterfaceIndex $($rede.InterfaceIndex) -NetworkCategory Private")
}

# 6. Iniciar e conferir ------------------------------------------------------------------
Write-Etapa 'Iniciando o serviço'
Start-Service -Name $NomeServico
$saude = Wait-Saude -Porta $porta -Segundos 60
if ($null -eq $saude) {
    throw "O servidor não respondeu em 60 s. Veja o log em $(Join-Path $logs 'servico.log')."
}
Write-Ok "servidor respondendo: versão $($saude.version), ambiente $($saude.environment)"

$estado = [ordered]@{
    instaladoEm     = (Get-Date).ToString('o')
    pastaInstalacao = $PastaInstalacao
    pastaDados      = $PastaDados
    servico         = $NomeServico
    conta           = $ContaServico
    grupoFirewall   = $GrupoFirewall
    porta           = $porta
}
$estado | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path (Get-PastaEstado $PastaDados) 'estado.json')

Write-Host ''
Write-Host 'Instalação concluída.' -ForegroundColor Green
Write-Host "  Endereço na rede: http://$($env:COMPUTERNAME):$porta"
Write-Host '  Próximos passos (veja LEIA-ME.md): configurar-windows.ps1 (energia e Windows Update)'
Write-Host '  e conferir na BIOS que o PC liga sozinho quando a energia volta.'
