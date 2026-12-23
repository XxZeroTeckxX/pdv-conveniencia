# Arquitetura

O servidor é a única fonte da verdade: só ele abre o banco, calcula e grava. O aplicativo do
caixa é uma janela dedicada que carrega a interface do servidor e calcula carrinho, combos e
troco localmente, para responder na hora.

## Venda à prova de queda

A venda fica gravada inteira ou não fica, e nunca em dobro.

1. No primeiro produto, o caixa cria um identificador único e o guarda com o carrinho.
2. Ao finalizar, o servidor grava venda, itens, pagamentos e baixas de estoque em uma única
   transação do SQLite.
3. Se a resposta não chegar, o caixa reenvia o mesmo pedido. Venda já gravada volta como está;
   venda que não chegou é gravada uma única vez.
4. O mesmo identificador com conteúdo diferente é recusado.
5. Se o computador do caixa desligar, a venda pendente é reenviada ao abrir o aplicativo.

Testes automatizados derrubam o servidor no meio da transação e conferem que nada parcial fica
no banco.

## Como os valores são guardados

| Valor               | Formato                          | Exemplo                |
| ------------------- | -------------------------------- | ---------------------- |
| Dinheiro            | inteiro em centavos              | R$ 12,90 vira `1290`   |
| Custo de referência | inteiro em centésimos de centavo | R$ 2,0833 vira `20833` |
| Quantidade          | inteiro em milésimos da unidade  | 3 un vira `3000`       |
| Taxa de pagamento   | inteiro em pontos-base           | 1,5% vira `150`        |

A saída de um lote leva a parte proporcional do custo restante. A última unidade leva o resto
exato, e a soma das saídas é sempre o custo total do lote.

## Garantias no próprio banco

- Gatilhos recusam alterar ou apagar movimentações, lotes, auditoria e itens de venda. Correção é
  sempre um estorno.
- Índices únicos impedem dois caixas abertos ao mesmo tempo e dois cancelamentos da mesma venda.
- Cada migração publicada tem checksum conferido na abertura. Um banco de exemplo por versão testa
  a migração de todas as versões anteriores até a atual.

## Combos

Cada tipo de oferta é uma regra com a mesma interface. O motor procura a combinação que dá o menor
total para o cliente, sem usar o mesmo item duas vezes. O desconto é rateado entre os itens pelo
método do maior resto, então o lucro por produto fecha no centavo.

## Backups

1. Cópia online do banco, sem parar as vendas.
2. Verificação de integridade e de chaves estrangeiras na cópia.
3. SHA-256, compactação, releitura e troca atômica para o nome final.

Antes de restaurar, o servidor faz um backup de segurança. Se algo falhar depois da troca, ele
volta sozinho ao estado anterior.

## Atualização

- O servidor instala versões lado a lado e volta para a anterior se a verificação de saúde não
  passar.
- O aplicativo do caixa baixa a versão nova em segundo plano, confere a assinatura Ed25519 e o
  SHA-256 e instala na abertura seguinte.

## Metas de desempenho

Medidas por testes automatizados no percentil 95, com 10 mil produtos e três anos simulados.

| Operação                                       | Limite |
| ---------------------------------------------- | ------ |
| Achar o produto pelo código, no caixa          | 1 ms   |
| Recalcular carrinho de 50 linhas com 50 combos | 5 ms   |
| Consultar código de barras na API              | 10 ms  |
| Finalizar uma venda completa                   | 100 ms |
| Relatório de lucro de um ano                   | 2 s    |
