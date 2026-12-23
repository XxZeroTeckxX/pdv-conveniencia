# PDV Conveniência

[![Testes](https://github.com/XxZeroTeckxX/pdv-conveniencia/actions/workflows/testes.yml/badge.svg?branch=main)](https://github.com/XxZeroTeckxX/pdv-conveniencia/actions/workflows/testes.yml)
[![Varredura de segredos](https://github.com/XxZeroTeckxX/pdv-conveniencia/actions/workflows/segredos.yml/badge.svg?branch=main)](https://github.com/XxZeroTeckxX/pdv-conveniencia/actions/workflows/segredos.yml)
[![Versão](https://img.shields.io/github/v/release/XxZeroTeckxX/pdv-conveniencia?label=vers%C3%A3o&color=blue)](https://github.com/XxZeroTeckxX/pdv-conveniencia/releases/latest)
![Node.js 26](https://img.shields.io/badge/Node.js-26-5FA04E?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)

Sistema completo de caixa, vendas, estoque e lucro para loja de conveniência. Roda na rede
local, sem depender da internet, com um servidor Windows e um aplicativo dedicado para o caixa.

![Tela de venda com produtos de exemplo](docs/telas/venda.png)

## O que ele faz

- **Venda pelo teclado e pelo leitor:** código de barras, busca por nome, pagamento misto
  (dinheiro, Pix, débito e crédito) e troco calculado na hora.
- **Estoque por lote e validade:** sai primeiro o que vence primeiro (FEFO), com alertas de
  vencimento e de estoque mínimo.
- **Combos:** o motor escolhe a combinação com o menor total para o cliente.
- **Caixa:** abertura, sangria, suprimento e fechamento com contagem de cédulas.
- **Lucro de verdade:** preço e custo ficam congelados em cada venda, e os relatórios descontam
  taxas e perdas.
- **Backups automáticos:** duas vezes por dia, com verificação de integridade e restauração pela
  própria tela.
- **Atualização assinada:** o aplicativo do caixa confere a assinatura Ed25519 e o SHA-256 antes
  de instalar uma versão nova.

| Produtos                                      | Relatórios                                       |
| --------------------------------------------- | ------------------------------------------------ |
| ![Lista de produtos](docs/telas/produtos.png) | ![Relatório de lucro](docs/telas/relatorios.png) |

As telas usam dados fictícios.

## Como foi construído

```mermaid
flowchart LR
  L[Leitor de código de barras] --> A[App do caixa<br/>Electron]
  A -- rede local --> S[Servidor<br/>Node.js + Fastify]
  S --> D[(SQLite)]
  S --> B[Backups verificados]
  R[Regras puras<br/>packages/domain] -.-> A
  R -.-> S
```

| Parte             | Tecnologia                                                          |
| ----------------- | ------------------------------------------------------------------- |
| `apps/server`     | Node.js 26, Fastify, SQLite, migrações com verificação por checksum |
| `apps/web`        | React, Vite, TypeScript                                             |
| `apps/desktop`    | Electron, com isolamento de contexto e atualização assinada         |
| `packages/domain` | Regras de dinheiro, estoque, combos e caixa, sem banco e sem rede   |
| `deploy/windows`  | Serviço do Windows em C# e scripts em PowerShell                    |

Três decisões que sustentam o sistema:

1. **Venda à prova de queda.** Cada venda tem um identificador próprio e é gravada em uma única
   transação. Se a rede cair no meio, o caixa reenvia e a venda nunca sai em dobro.
2. **Nenhum centavo perdido.** Dinheiro é inteiro em centavos, e o custo do lote é rateado até
   fechar exato.
3. **As mesmas regras nos dois lados.** O caixa calcula na hora, e o servidor recalcula e confere
   com o mesmo código.

Mais detalhes em [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Desempenho

Medido no computador de desenvolvimento, com três anos simulados de loja: 300 mil vendas, 1 milhão de
itens e 10 mil produtos.

| Operação                                          | Tempo (p95) |
| ------------------------------------------------- | ----------- |
| Consultar um produto pelo código de barras        | 0,4 ms      |
| Recalcular um carrinho de 50 linhas com 50 combos | 1,5 ms      |
| Finalizar uma venda completa                      | 5 ms        |
| Buscar pelo nome entre 10 mil produtos            | 13 ms       |
| Lucro de um mês, com 8 mil vendas                 | 0,15 s      |
| Lucro de um ano, com 100 mil vendas               | 0,7 s       |

Cada operação tem um limite, conferido por teste automático com `npm run perf`.

## Testes

Mais de 1.400 testes automatizados cobrem regras de negócio, API, migrações de banco, telas e
desempenho. A cada mudança, o GitHub roda a verificação num Windows limpo: formatação, lint, tipos, o
serviço em C#, as telas no Edge e o app do caixa em Electron.

```bash
npm install
npm run check:fast   # formatação, lint, tipos e testes rápidos
npm run check        # tudo, incluindo testes de tela e de desempenho
```

A verificação completa roda no Windows, o sistema em que o PDV é usado. As regras do projeto estão em
[CONTRIBUTING.md](CONTRIBUTING.md).

## Rodar em desenvolvimento

Requer Node.js 26.

```bash
npm install
npm run dev          # servidor em 8471 e interface em http://localhost:5173
npm run seed:dev     # produtos, estoque e vendas de exemplo (com o servidor parado)
```

## Versões e segurança

O que mudou em cada versão está no [CHANGELOG.md](CHANGELOG.md). Para relatar uma falha de segurança
em particular, veja [SECURITY.md](SECURITY.md).

## Licença

Código publicado para avaliação técnica. Todos os direitos reservados: veja [LICENSE](LICENSE).
