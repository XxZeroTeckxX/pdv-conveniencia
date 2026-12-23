# Como trabalhar no projeto

## Preparar

Node.js 26 e Windows, com o Edge instalado para os testes de tela.

```bash
npm install
npm run dev
npm run seed:dev   # dados de exemplo, com o servidor parado
```

## Antes de cada commit

```bash
npm run check:fast   # formatação, lint, tipos e testes rápidos
npm run check        # tudo, incluindo telas e desempenho
```

O GitHub repete a verificação num Windows limpo a cada envio.

## Regras que o projeto segue

- **Dinheiro é inteiro em centavos**, e quantidade é inteiro em milésimos da unidade. Nunca ponto
  flutuante.
- **Regra de negócio mora em `packages/domain`**, sem banco e sem rede, sempre com teste.
- **Migração publicada não muda.** O servidor confere o checksum de cada uma. Mudança no banco é uma
  migração nova.
- **Nada se apaga.** Venda se cancela, produto se desativa e movimentação se estorna.
- **Preço e custo ficam congelados** em cada item vendido.
- **Correção vem com teste** que falha sem ela e passa com ela, no mesmo commit.
- **Código em inglês; telas, documentos e commits em português.**
- Testes lentos (telas, backup com arquivos, desempenho) terminam em `.slow.test.ts`.
