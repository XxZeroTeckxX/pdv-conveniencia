# Política de segurança

## Como relatar uma falha

Use o [relato privado do GitHub](https://github.com/XxZeroTeckxX/pdv-conveniencia/security/advisories/new):
só o autor recebe. Falhas de segurança não devem ir para as issues, que são públicas.

Ajuda muito informar a versão, os passos para reproduzir e o que alguém conseguiria fazer com a falha.

## Versão com suporte

A mais recente, em [Releases](https://github.com/XxZeroTeckxX/pdv-conveniencia/releases).

## Como o sistema se protege

- **Acesso:** o PIN é guardado com scrypt e sal aleatório. Depois de cinco erros, a espera começa em
  30 segundos e dobra até uma hora.
- **Sessão:** o cookie não é lido pela página e só vale no próprio endereço. A sessão cai sem uso.
- **Rede:** a regra de firewall da instalação só aceita computadores da mesma rede local.
- **App do caixa:** a página roda isolada, sem acesso ao Node.js, e não navega para fora do servidor.
- **Atualização:** só entra instalador com assinatura Ed25519 válida e SHA-256 conferido.
- **Dados:** o próprio banco recusa apagar vendas, movimentações e fechamentos.
- **Repositório:** senhas, chaves e bancos ficam fora do Git. Cada envio passa por uma varredura de
  segredos em todo o histórico.
