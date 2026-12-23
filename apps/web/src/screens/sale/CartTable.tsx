// Os produtos da venda. A lista rola dentro do cartão: com muitos produtos, o campo de
// leitura, o total e os botões continuam à vista, e a linha escolhida também.
import { useEffect, useRef } from 'react';
import { lineTotalCents, type CartLine, type PromotionResult } from '@pdv/domain';
import { lineKey } from '../../logic/sale-state.ts';
import { amount } from '../../logic/text.ts';

const MAX_FIXED_COMBOS = 3;

export function CartTable({
  lines,
  selected,
  warnings,
  problem,
  promotions,
  onSelect,
}: {
  lines: readonly CartLine[];
  selected: number;
  /** Aviso de estoque de cada linha, da última conferência. */
  warnings: ReadonlyMap<string, { text: string; expired: boolean }>;
  /** Produto que não pode ser vendido, e por quê. */
  problem: { key: string; label: string } | null;
  promotions: PromotionResult;
  onSelect: (index: number) => void;
}) {
  const box = useRef<HTMLElement>(null);
  const combos = promotions.applications;
  const count = lines.reduce((sum, line) => sum + line.packs, 0);
  useEffect(() => {
    const list = box.current;
    if (list === null) return;
    // O cabeçalho e os combos ficam por cima da lista: a linha escolhida para antes deles.
    const covered = (part: string): string =>
      `${String(list.querySelector<HTMLElement>(part)?.offsetHeight ?? 0)}px`;
    list.style.scrollPaddingBlock = `${covered('thead')} ${covered('tfoot.fixed')}`;
    list.querySelector('tr.selected')?.scrollIntoView({ block: 'nearest' });
  }, [selected, count, combos.length]);

  return (
    <section ref={box} className="card flush sale-box" aria-label="Produtos da venda">
      <table className="table sale-cart">
        <thead>
          <tr>
            <th>Produto</th>
            <th className="money">Qtd.</th>
            <th className="money">Preço</th>
            <th className="money">Total</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => {
            const key = lineKey(line);
            const warning = warnings.get(key);
            return (
              <tr
                key={key}
                className={index === selected ? 'selected' : ''}
                onClick={() => {
                  onSelect(index);
                }}
              >
                <td className="long-text">
                  <strong>{line.description}</strong>
                  {'\u2002'}
                  {problem?.key === key ? (
                    <span className="badge red">{problem.label}</span>
                  ) : (
                    warning !== undefined && (
                      <span className={`badge ${warning.expired ? 'red' : 'orange'}`}>
                        {warning.text}
                      </span>
                    )
                  )}
                  {(promotions.lineDiscounts[index] ?? 0) > 0 && (
                    <span className="badge green">Combo</span>
                  )}
                </td>
                <td className="money">{line.packs}</td>
                <td className="money">{amount(line.unitPriceCents)}</td>
                <td className="money">{amount(lineTotalCents(line))}</td>
              </tr>
            );
          })}
        </tbody>
        {combos.length > 0 && (
          // Poucos combos ficam sempre à vista; muitos cobririam os produtos.
          <tfoot className={combos.length <= MAX_FIXED_COMBOS ? 'fixed' : undefined}>
            {combos.map((item) => (
              <tr key={item.promotionId} className="sale-combo">
                <td colSpan={3}>
                  Combo {item.name}
                  {item.times > 1 && ` × ${String(item.times)}`}
                </td>
                <td className="money">{amount(-item.discountCents)}</td>
              </tr>
            ))}
          </tfoot>
        )}
      </table>
    </section>
  );
}
