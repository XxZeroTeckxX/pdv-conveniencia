import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { isIsoDate, MAX_ENTRY_LINES } from '@pdv/domain';
import { AppError } from '../src/errors.ts';
import { parseInput } from '../src/http/validation.ts';
import { addUser, loginAs, startAuthApp, withSession } from './helpers/auth-app.ts';

function messageOf(schema: z.ZodType, input: unknown): string {
  try {
    parseInput(schema, input);
  } catch (error) {
    if (error instanceof AppError) return error.message;
    throw error;
  }
  throw new Error('devia ter recusado');
}

describe('mensagens da validação em português, com o nome do campo na tela', () => {
  it('texto comprido, número grande, pequeno e do tipo errado', () => {
    const body = z.object({
      name: z.string().max(80),
      minStockMilli: z.number().int().min(0),
    });
    const name = 'Bala';
    expect(messageOf(body, { name: 'x'.repeat(81), minStockMilli: 0 })).toBe(
      'Nome: use no máximo 80 letras.',
    );
    expect(messageOf(body, { name, minStockMilli: 17_891_000_100_100_000 })).toBe(
      'Avisar quando restar menos de: número grande demais.',
    );
    expect(messageOf(body, { name, minStockMilli: -1 })).toBe(
      'Avisar quando restar menos de: número pequeno demais.',
    );
    expect(messageOf(body, { name, minStockMilli: 'x' })).toBe(
      'Avisar quando restar menos de: valor que não dá para usar.',
    );
  });

  it('diz a linha da entrada ou da venda', () => {
    const body = z.object({
      lines: z
        .array(
          z.object({ expiryDate: z.string().refine(isIsoDate, 'essa data não existe').nullable() }),
        )
        .max(MAX_ENTRY_LINES),
    });
    expect(messageOf(body, { lines: [{ expiryDate: null }, { expiryDate: '2027-02-31' }] })).toBe(
      'Linha 2: Validade: essa data não existe.',
    );
  });

  it('campo que a pessoa não vê: sem nome técnico', () => {
    expect(messageOf(z.object({ clientId: z.string() }), {})).toBe(
      'Não consegui entender o que foi enviado. Tente de novo.',
    );
  });

  it('pela API: nenhuma resposta em inglês, e código comprido só não é encontrado', async () => {
    const ctx = await startAuthApp();
    const session = withSession(
      await loginAs(ctx, await addUser(ctx, 'Loja', 'admin', '2580'), '2580'),
    );
    const long = 'x'.repeat(150);
    const get = async (url: string) => {
      const response = await ctx.app.inject({ url, ...session });
      return { status: response.statusCode, body: response.body };
    };
    for (const url of ['/api/sales/abc', '/api/products/0', '/api/stock/entries/1.5']) {
      const answer = await get(url);
      expect(answer.status, url).toBe(404);
      expect(answer.body, url).toContain('Não existe nada neste endereço.');
    }
    const search = await get(`/api/sales?product=${long}`);
    expect(search).toMatchObject({ status: 400 });
    expect(search.body).toContain('Produto vendido: use no máximo 100 letras.');
    // Nome de 49 letras no campo de código: a tela procura pelo nome em seguida (SRV-9).
    const name = encodeURIComponent('Refrigerante Guaraná Antarctica Zero Açúcar 350ml');
    expect((await get(`/api/products/by-code/${name}`)).status).toBe(404);
    expect((await get(`/api/products/by-code/${long}`)).status).toBe(404);
  });
});
