# Instalação e operação

Este guia acompanha o pacote gerado por `npm run release`.

## Servidor

1. Compile o serviço uma vez com `npm run build:service` e gere o pacote com `npm run release`.
2. Extraia o pacote no computador que ficará ligado.
3. Como administrador, rode `scripts\instalar-servidor.ps1`. Ele instala o serviço do Windows, abre
   a porta só para a rede local e cria a pasta de dados em `C:\ProgramData\PDV-Conveniencia`.
4. Abra `http://localhost:8470` e crie o primeiro usuário.

Para atualizar, rode `scripts\atualizar.ps1` com o pacote novo. O script faz um backup antes e volta
para a versão anterior se a verificação de saúde não passar.

## Caixa

No computador do caixa, abra `http://PC-LOJA:8470/instalar`, trocando `PC-LOJA` pelo nome do
servidor. O endereço padrão do aplicativo fica em `config/caixa.json`.

## Backup

Os backups automáticos rodam às 03:00 e às 15:00. A tela Ajustes, em Backup, baixa uma cópia para
guardar fora do computador e restaura qualquer cópia da lista.

Se o banco não abrir, use a linha de comando com o serviço parado:

```powershell
$pdv = "C:\Program Files\PDV-Conveniencia\current"
& "$pdv\node\node.exe" "$pdv\app\server\cli.mjs" --config "C:\ProgramData\PDV-Conveniencia\config.json" restore --arquivo D:\copia.zip
```
