// Formulário do combo.
import { describe, expect, it } from 'vitest';
import type { PromotionView } from '../api/types.ts';
import {
  addGroup,
  addGroupProduct,
  buildCombo,
  comboFormFrom,
  comboItemsText,
  comboPreview,
  comboStopped,
  emptyComboForm,
  mergeComboForm,
  removeGroup,
  removeGroupProduct,
  sameComboForm,
  setGroupUnits,
  type ComboForm,
} from './promotion-form.ts';

const COCA = { id: 1, name: 'Coca-Cola Lata', priceCents: 600, active: true };
const SALG = { id: 2, name: 'Salgadinho', priceCents: 900, active: true };
const BATATA = { id: 3, name: 'Batata', priceCents: 950, active: true };

function cocaAndSnack(price: string): ComboForm {
  let form = { ...emptyComboForm(), name: 'Coca + salgadinho', price };
  form = setGroupUnits(form, 1, '2');
  form = addGroupProduct(form, 1, COCA);
  form = addGroup(form);
  form = addGroupProduct(form, 2, SALG);
  return addGroupProduct(form, 2, BATATA);
}

describe('formulário do combo', () => {
  it('monta o pedido com os itens em milésimos e confere como o servidor', () => {
    const form = cocaAndSnack('18,00');
    expect(buildCombo(form)).toEqual({
      ok: true,
      body: {
        name: 'Coca + salgadinho',
        priceCents: 1800,
        active: true,
        groups: [
          { qtyMilli: 2000, productIds: [1] },
          { qtyMilli: 1000, productIds: [2, 3] },
        ],
      },
    });
  });

  it('diz o que está errado e em que campo', () => {
    const form = cocaAndSnack('18,00');
    const refused = (changed: ReturnType<typeof cocaAndSnack>): string => {
      const result = buildCombo(changed);
      return result.ok ? '' : `${result.field ?? '-'} | ${result.error}`;
    };
    expect(refused({ ...form, name: '  ', price: '' })).toBe('name | Informe o nome do combo.');
    expect(refused({ ...form, price: '' })).toBe('price | Informe o preço do combo (ex.: 18,00).');
    expect(refused({ ...form, price: '18,005' })).toBe(
      'price | Não entendi o preço "18,005". Ex.: 12,50.',
    );
    for (const units of ['1,5', '1000', '0', '']) {
      expect(refused(setGroupUnits(form, 1, units)), units).toBe(
        'units-1 | Item 1: a quantidade vai de 1 a 99.',
      );
    }
    expect(refused(removeGroupProduct(form, 1, COCA.id))).toBe(
      'search-1 | Item 1: escolha pelo menos um produto.',
    );
  });

  it('produto repetido no item não entra duas vezes; item some e volta', () => {
    const form = cocaAndSnack('18,00');
    expect(addGroupProduct(form, 1, COCA)).toEqual(form);
    expect(removeGroup(form, 2).groups.map((group) => group.key)).toEqual([1]);
    expect(addGroup(removeGroup(form, 2)).groups.map((group) => group.key)).toEqual([1, 2]);
    expect(removeGroup(removeGroup(form, 2), 1).groups).toHaveLength(1);
  });

  it('mostra o preço sem o combo e avisa quando o combo não dá desconto', () => {
    expect(comboPreview(cocaAndSnack('18,00'))).toEqual({
      separate: 'R$\u00a021,00 a R$\u00a021,50',
      saving: 'R$\u00a03,00 a R$\u00a03,50',
      warning: null,
    });
    expect(comboPreview(cocaAndSnack('21,20'))).toEqual({
      separate: 'R$\u00a021,00 a R$\u00a021,50',
      saving: 'até R$\u00a00,30',
      warning: 'Com os produtos mais baratos o combo não dá desconto: aí ele não entra na venda.',
    });
    expect(comboPreview(cocaAndSnack('21,50'))?.warning).toBe(
      'Por esse preço o combo não dá desconto: ele não entra na venda.',
    );
    expect(comboPreview(emptyComboForm())).toBeNull();
  });

  const view: PromotionView = {
    id: 7,
    type: 'combo',
    name: 'Coca + salgadinho',
    active: false,
    priceCents: 1800,
    groups: [
      { qtyMilli: 2000, products: [COCA] },
      { qtyMilli: 1000, products: [SALG, BATATA] },
    ],
    normalRange: { minCents: 2100, maxCents: 2150 },
    createdAt: '2026-12-20T15:00:00.000Z',
    updatedAt: '2026-12-20T15:00:00.000Z',
  };

  it('duas telas no mesmo combo: uma mudança não desfaz a outra', () => {
    const opened = comboFormFrom(view);
    const typed = { ...opened, name: 'Coca e salgado' };
    const merge = mergeComboForm(opened, typed, { ...view, priceCents: 1600, active: true });
    expect(merge).toEqual({
      form: { ...typed, price: '16,00', active: true },
      taken: ['preço (agora R$\u00a016,00)', 'agora está valendo'],
      clashes: [],
    });
    // Os itens mudaram nos dois: fica o daqui, com aviso.
    const more = addGroupProduct(opened, 1, SALG);
    const current = { ...view, groups: [{ qtyMilli: 3000, products: [COCA] }] };
    expect(mergeComboForm(opened, more, current)).toEqual({
      form: more,
      taken: [],
      clashes: ['itens (agora 3 Coca-Cola Lata)'],
    });
    expect(sameComboForm(opened, { ...opened, price: '18' })).toBe(true);
    expect(sameComboForm(opened, more)).toBe(false);
  });

  it('abre o combo salvo e descreve os itens para a lista', () => {
    const form = comboFormFrom(view);
    expect(form).toMatchObject({ price: '18,00', active: false });
    expect(form.groups.map((group) => [group.key, group.units])).toEqual([
      [1, '2'],
      [2, '1'],
    ]);
    expect(comboItemsText(view.groups)).toBe('2 Coca-Cola Lata + 1 Salgadinho ou Batata');
  });

  it('diz quando o combo não entra na venda porque o item saiu de linha', () => {
    const out = { ...SALG, active: false };
    const groups = (products: (typeof COCA)[]) => [
      { qtyMilli: 2000, products: [COCA] },
      { qtyMilli: 1000, products },
    ];
    expect(comboStopped(groups([SALG, BATATA]))).toBeNull();
    expect(comboStopped(groups([out, BATATA]))).toBeNull();
    expect(comboStopped(groups([out]))).toBe('Não entra na venda: Salgadinho está fora de linha.');
    expect(comboStopped(groups([out, { ...BATATA, active: false }]))).toBe(
      'Não entra na venda: Salgadinho, Batata estão fora de linha.',
    );
  });
});
