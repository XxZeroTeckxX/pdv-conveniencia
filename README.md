# PDV Conveniência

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

## Testes

Mais de 1.000 testes automatizados cobrem regras de negócio, API, migrações de banco, tela e
desempenho, com volume simulado de 10 mil produtos e 1 milhão de itens vendidos.

```bash
npm install
npm run check:fast   # formatação, lint, tipos e testes rápidos
npm run check        # tudo, incluindo testes de tela e de desempenho
```

A verificação completa roda no Windows, o sistema em que o PDV é usado.

## Rodar em desenvolvimento

Requer Node.js 26.

```bash
npm install
npm run dev          # servidor em 8471 e interface em http://localhost:5173
npm run seed:dev     # produtos, estoque e vendas de exemplo (com o servidor parado)
```

## Licença

Código publicado para avaliação técnica. Todos os direitos reservados: veja [LICENSE](LICENSE).
