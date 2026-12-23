import { describe, expect, it } from 'vitest';
import { errorFrom } from '../api/client.ts';
import type { Product } from '../api/types.ts';
import {
  addScannedCode,
  buildProductInput,
  codeField,
  codeHint,
  describePriceChange,
  emptyForm,
  formFromProduct,
  inTypedOrder,
  mergeProductForm,
  newCodeRow,
  packPriceHint,
  profitHint,
  sameProductForm,
  type ProductForm,
} from './product-form.ts';

function form(overrides: Partial<ProductForm> = {}): ProductForm {
  return {
    ...emptyForm('7894900011517'),
    name: 'Coca-Cola Lata 350ml',
    price: '6,00',
    cost: '3,50',
    ...overrides,
  };
}

const PRODUCT: Product = {
  id: 7,
  name: 'Bombom',
  categoryId: 5,
  categoryName: 'Doces e chocolates',
  categoryActive: true,
  unit: 'UN',
  priceCents: 150,
  refCost: 8333,
  minStockMilli: 24_000,
  tracksExpiry: true,
  expiryAlertDays: null,
  active: true,
  createdAt: '2026-12-20T12:00:00.000Z',
  updatedAt: '2026-12-20T12:00:00.000Z',
  codes: [
    {
      code: 'BOMBOM',
      kind: 'internal',
      factorMilli: 1000,
      label: null,
      ownPriceCents: null,
      priceCents: 150,
    },
    {
      code: '2000000000015',
      kind: 'barcode',
      factorMilli: 24_000,
      label: 'Caixa 24',
      ownPriceCents: 3200,
      priceCents: 3200,
    },
  ],
};

describe('formulário de produto', () => {
  it('produto novo pelo leitor já vem com o código', () => {
    expect(emptyForm('789').codes.map((row) => row.code)).toEqual(['789']);
    expect(emptyForm().codes.map((row) => row.code)).toEqual(['']);
  });

  it('monta o produto para a API, em inteiros', () => {
    const result = buildProductInput(
      form({
        categoryId: '3',
        cost: '2,0833',
        minStock: '24',
        tracksExpiry: true,
        expiryAlertDays: '5',
        codes: [
          { ...newCodeRow('7894900011517'), units: '1' },
          { ...newCodeRow('17894900011514'), units: '12', label: ' Fardo   12 ', ownPrice: '65' },
          newCodeRow(''),
        ],
      }),
    );
    expect(result).toEqual({
      ok: true,
      input: {
        name: 'Coca-Cola Lata 350ml',
        categoryId: 3,
        priceCents: 600,
        refCost: 20_833,
        minStockMilli: 24_000,
        tracksExpiry: true,
        expiryAlertDays: 5,
        active: true,
        codes: [
          { code: '7894900011517', factorMilli: 1000, label: null, ownPriceCents: null },
          { code: '17894900011514', factorMilli: 12_000, label: 'Fardo 12', ownPriceCents: 6500 },
        ],
      },
    });
  });

  it('custo e estoque mínimo vazios valem zero; sem validade, sem alerta próprio', () => {
    const result = buildProductInput(form({ cost: '', minStock: '', expiryAlertDays: '9' }));
    expect(result).toMatchObject({
      ok: true,
      input: { refCost: 0, minStockMilli: 0, expiryAlertDays: null },
    });
  });

  it('diz o que está errado antes de enviar', () => {
    const errorOf = (overrides: Partial<ProductForm>): string => {
      const result = buildProductInput(form(overrides));
      return result.ok ? '' : result.error;
    };
    expect(errorOf({ name: '  ' })).toContain('nome');
    expect(errorOf({ price: '' })).toContain('preço de venda');
    expect(errorOf({ price: '0' })).toContain('preço de venda');
    // "Informe o preço", com ele escrito, não dizia o que fazer.
    expect(errorOf({ price: '4,505' })).toBe('Não entendi o preço "4,505". Ex.: 12,50.');
    expect(errorOf({ price: '100.000,01' })).toContain('passa de R$\u00a0100.000,00');
    expect(errorOf({ cost: '100.000,01' })).toBe('O custo vai até R$\u00a0100.000,00.');
    expect(errorOf({ cost: '2,12345' })).toContain('4 casas');
    expect(errorOf({ minStock: '1,5' })).toContain('inteiro');
    expect(errorOf({ tracksExpiry: true, expiryAlertDays: '400' })).toContain('1 a 365');
    expect(errorOf({ codes: [{ ...newCodeRow('PAO'), units: '0' }] })).toContain('Código PAO');
    expect(errorOf({ codes: [{ ...newCodeRow('PAO'), ownPrice: '5' }] })).toContain(
      'mais de uma unidade',
    );
    expect(errorOf({ codes: [{ ...newCodeRow('PAO'), units: '6', ownPrice: 'abc' }] })).toContain(
      'preço da embalagem',
    );
  });

  it('volta do produto salvo para os campos, e de novo para o mesmo produto', () => {
    const fields = formFromProduct(PRODUCT);
    expect(fields).toMatchObject({
      name: 'Bombom',
      categoryId: '5',
      price: '1,50',
      cost: '0,8333',
      minStock: '24',
      tracksExpiry: true,
      expiryAlertDays: '',
    });
    expect(fields.codes.map((row) => [row.code, row.units, row.label, row.ownPrice])).toEqual([
      ['BOMBOM', '1', '', ''],
      ['2000000000015', '24', 'Caixa 24', '32,00'],
    ]);
    expect(buildProductInput(fields)).toMatchObject({
      ok: true,
      input: {
        priceCents: 150,
        refCost: 8333,
        codes: [
          { code: 'BOMBOM', factorMilli: 1000, ownPriceCents: null },
          { code: '2000000000015', factorMilli: 24_000, ownPriceCents: 3200 },
        ],
      },
    });
  });

  it('sem aviso de "restar menos de", o campo fica vazio, e vazio volta a ser zero', () => {
    const fields = formFromProduct({ ...PRODUCT, minStockMilli: 0 });
    expect(fields.minStock).toBe('');
    expect(buildProductInput(fields)).toMatchObject({ ok: true, input: { minStockMilli: 0 } });
  });

  it('lucro por unidade enquanto digita', () => {
    const hint = (price: string, cost: string) => profitHint(form({ price, cost }));
    expect(hint('10', '6')).toEqual({
      text: 'Lucro de R$\u00a04,00 por unidade (40%).',
      loss: false,
    });
    expect(hint('7', '3,2167')?.text).toBe('Lucro de R$\u00a03,78 por unidade (54%).');
    expect(hint('3', '4')).toEqual({
      text: 'Abaixo do custo: perde R$\u00a01,00 por unidade.',
      loss: true,
    });
    // Custo não digitado não é lucro de 100%.
    expect(hint('10', '')?.text).toBe('Digite o custo para ver o lucro.');
    expect(hint('10', '0')?.text).toBe('Digite o custo para ver o lucro.');
    expect(hint('', '6')).toBeNull();
    expect(hint('10', 'x')).toBeNull();
  });

  it('aviso do código enquanto digita', () => {
    expect(codeHint('pão')).toEqual({ error: null, warning: null });
    expect(codeHint('7894900011517')).toEqual({ error: null, warning: null });
    expect(codeHint('7894900011518').warning).toContain('dígito verificador');
    expect(codeHint('PAO*').error).toContain('letras, números e hífen');
    expect(codeHint('')).toEqual({ error: null, warning: null });
  });

  it('mostra o preço que a embalagem vai ter', () => {
    const fields = form();
    // A unidade usa o preço do produto, que já está na tela.
    expect(packPriceHint(fields, { ...newCodeRow('X'), units: '1' })).toBe('');
    expect(packPriceHint(fields, { ...newCodeRow('X'), units: '12' })).toBe(
      'Em branco: R$\u00a072,00 (12 × o preço).',
    );
    expect(packPriceHint(fields, { ...newCodeRow('X'), units: '12', ownPrice: '65' })).toBe(
      'Sai R$\u00a05,42 a unidade.',
    );
    expect(packPriceHint(form({ price: '' }), newCodeRow('X'))).toBe('');
  });

  it('histórico de preço em texto', () => {
    const base = { id: 1, actor: 'Ana', at: '2026-12-20T12:00:00.000Z' };
    expect(
      describePriceChange({ ...base, field: 'price', code: null, oldValue: 600, newValue: 650 }),
    ).toEqual({
      what: 'Preço de venda',
      from: 'R$\u00a06,00',
      to: 'R$\u00a06,50',
    });
    expect(
      describePriceChange({ ...base, field: 'cost', code: null, oldValue: null, newValue: 20_833 }),
    ).toEqual({
      what: 'Custo',
      from: '—',
      to: 'R$\u00a02,0833',
    });
    expect(
      describePriceChange({
        ...base,
        field: 'pack_price',
        code: '17894900011514',
        oldValue: 6500,
        newValue: null,
      }),
    ).toEqual({
      what: 'Preço da embalagem 17894900011514',
      from: 'R$\u00a065,00',
      to: 'sem preço próprio',
    });
  });
});

describe('erro da API com detalhes', () => {
  it('guarda os códigos a confirmar que o servidor mandou', () => {
    const error = errorFrom(409, {
      error: {
        code: 'CODE_NEEDS_CONFIRMATION',
        message: 'confira',
        details: { codes: [{ code: '7894900011518', warning: 'x' }] },
      },
    });
    expect(error.details).toEqual({ codes: [{ code: '7894900011518', warning: 'x' }] });
    expect(errorFrom(400, { error: { code: 'X', message: 'y' } }).details).toBeNull();
  });
});

describe('duas telas no mesmo produto', () => {
  const opened = formFromProduct(PRODUCT);
  const saved = (changes: Partial<Product>): Product => ({ ...PRODUCT, ...changes });
  const row = (code: string): number => opened.codes.findIndex((item) => item.code === code);
  const codesOf = (value: ProductForm): string[] =>
    value.codes.map((item) => `${item.code} ×${item.units} ${item.ownPrice}`.trim());

  it('o que só mudou em outro lugar entra; o que foi digitado aqui fica', () => {
    const typed = { ...opened, name: 'Bombom Branco', minStock: '30' };
    const merge = mergeProductForm(opened, typed, saved({ priceCents: 175, refCost: 9000 }));
    expect(merge.form).toMatchObject({
      name: 'Bombom Branco',
      minStock: '30',
      price: '1,75',
      cost: '0,90',
    });
    expect(merge.taken).toEqual(['preço (agora R$\u00a01,75)', 'custo (agora R$\u00a00,90)']);
    expect(merge.clashes).toEqual([]);
  });

  it('mudou nos dois: fica o digitado, com o valor gravado no aviso; igual não é conflito', () => {
    const typed = { ...opened, price: '2' };
    const other = mergeProductForm(opened, typed, saved({ priceCents: 175 }));
    expect(other.form.price).toBe('2');
    expect(other.clashes).toEqual(['preço (agora R$\u00a01,75)']);
    // A própria gravação, com a resposta perdida: nada a dizer.
    const mine = mergeProductForm(opened, typed, saved({ priceCents: 200 }));
    expect(mine).toMatchObject({ taken: [], clashes: [] });
  });

  it('códigos: cada linha é uma mudança', () => {
    const [unit, box] = PRODUCT.codes;
    if (unit === undefined || box === undefined) throw new Error('sem códigos');
    const extra = { ...box, code: 'CX6', factorMilli: 6000, label: 'Caixa 6', ownPriceCents: null };
    // Lá entrou a caixa de 6 e a de 24 mudou de preço; aqui, só o nome.
    const current = saved({ codes: [unit, extra, { ...box, ownPriceCents: 3000 }] });
    const typed = { ...opened, name: 'Outro' };
    const merge = mergeProductForm(opened, typed, current);
    expect(codesOf(merge.form)).toEqual(['BOMBOM ×1', '2000000000015 ×24 30,00', 'CX6 ×6']);
    expect(merge.taken).toEqual(['códigos']);
    // As linhas continuam as mesmas: o cursor não sai do campo.
    expect(merge.form.codes[1]?.key).toBe(opened.codes[1]?.key);

    // Tirado aqui e mudado lá; mudado aqui e tirado lá.
    const without = { ...opened, codes: [...opened.codes].splice(0, 1) };
    expect(mergeProductForm(opened, without, current).clashes).toEqual(['códigos']);
    const changed = {
      ...opened,
      codes: opened.codes.map((item, index) =>
        index === row('2000000000015') ? { ...item, ownPrice: '28,00' } : item,
      ),
    };
    const gone = mergeProductForm(opened, changed, saved({ codes: [unit] }));
    expect(gone.clashes).toEqual(['códigos']);
    expect(codesOf(gone.form)).toEqual(['BOMBOM ×1', '2000000000015 ×24 28,00']);
    // Tirado lá, sem mexer aqui: sai. A linha nova daqui, ainda sem código, fica.
    const adding = { ...opened, codes: [...opened.codes, newCodeRow()] };
    const removed = mergeProductForm(opened, adding, saved({ codes: [unit] }));
    expect(codesOf(removed.form)).toEqual(['BOMBOM ×1', '×1']);
    expect(removed.clashes).toEqual([]);
  });

  it('digitar e voltar ao que era não é mudança; linha vazia também não', () => {
    expect(sameProductForm(opened, { ...opened, price: '1,5', name: ' Bombom ' })).toBe(true);
    expect(sameProductForm(opened, { ...opened, codes: [...opened.codes, newCodeRow()] })).toBe(
      true,
    );
    expect(sameProductForm(opened, { ...opened, price: '1,6' })).toBe(false);
    expect(sameProductForm(opened, { ...opened, active: false })).toBe(false);
    expect(
      sameProductForm(opened, { ...opened, codes: [...opened.codes, newCodeRow('PAO')] }),
    ).toBe(false);
  });
});

describe('o que o formulário recusa', () => {
  it('embalagem preenchida sem o código não some calada', () => {
    const pack = { ...newCodeRow('', '6'), label: 'Pack 6', ownPrice: '64,90' };
    const build = (rows: ProductForm['codes']): unknown =>
      buildProductInput(form({ codes: [...form().codes, ...rows] }));
    expect(build([pack])).toEqual({
      ok: false,
      error: 'Falta o código da embalagem "Pack 6": passe o leitor nela, ou tire a linha.',
      field: codeField(pack, 'code'),
    });
    expect(build([newCodeRow('', '6')])).toMatchObject({
      ok: false,
      error: 'Falta o código da embalagem de 6 unidades: passe o leitor nela, ou tire a linha.',
    });
    expect(build([newCodeRow()])).toMatchObject({ ok: true });
  });

  it('aviso de acabando grande demais diz o limite', () => {
    const errorOf = (minStock: string) => buildProductInput(form({ minStock }));
    for (const minStock of ['1000000', '17891000100100']) {
      expect(errorOf(minStock), minStock).toEqual({
        ok: false,
        error: '"Avisar quando restar menos de" vai até 999.999 unidades.',
        field: 'minStock',
      });
    }
    expect(errorOf('2,5')).toMatchObject({
      error: '"Avisar quando restar menos de" é um número inteiro.',
    });
  });

  it('outro código espera as unidades: o fardo não entra como 1', () => {
    const unit = form();
    const read = addScannedCode(unit, '17894900011514');
    expect(read.already).toBe(false);
    expect(read.row).toMatchObject({ code: '17894900011514', units: '' });
    expect(buildProductInput(read.form)).toEqual({
      ok: false,
      error: 'Código 17894900011514: digite quantas unidades ele tem.',
      field: codeField(read.row, 'units'),
    });
    expect(addScannedCode(read.form, '17894900011514')).toMatchObject({ already: true });
    // O primeiro é o da unidade, e a linha que a pessoa já preencheu fica como ela deixou.
    expect(addScannedCode(emptyForm(), '789').row.units).toBe('1');
    const typed = { ...unit, codes: [...unit.codes, { ...newCodeRow('', '6'), label: 'Pack' }] };
    expect(addScannedCode(typed, '789').row).toMatchObject({ units: '6', label: 'Pack' });
  });

  it('salvo, os códigos ficam na ordem em que estavam na tela', () => {
    const typed = form({ codes: [newCodeRow('7894900011517'), newCodeRow('1789', '12')] });
    const saved = form({ codes: [newCodeRow('1789', '12'), newCodeRow('7894900011517')] });
    expect(inTypedOrder(saved, typed).codes).toEqual(typed.codes);
  });

  it('sem custo, o campo vem vazio, pronto para digitar', () => {
    const free = formFromProduct({ ...PRODUCT, refCost: 0 });
    expect(free.cost).toBe('');
    expect(buildProductInput(free)).toMatchObject({ ok: true, input: { refCost: 0 } });
  });
});
