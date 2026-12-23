// Abas de uma área, cada uma com seu endereço.
import { NavLink } from 'react-router';

export interface TabItem {
  to: string;
  label: string;
}

export function Tabs({ label, items }: { label: string; items: readonly TabItem[] }) {
  return (
    <nav className="tabs" aria-label={label}>
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end>
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}

const CASH_TABS: readonly TabItem[] = [
  { to: '/caixa', label: 'Hoje' },
  { to: '/caixa/anteriores', label: 'Dias anteriores' },
  { to: '/vendas', label: 'Procurar venda' },
];

export function CashTabs() {
  return <Tabs label="Caixa" items={CASH_TABS} />;
}

const PRODUCT_TABS: readonly TabItem[] = [
  { to: '/produtos', label: 'Produtos' },
  { to: '/combos', label: 'Combos' },
  { to: '/produtos/categorias', label: 'Categorias' },
];

export function ProductTabs() {
  return <Tabs label="Produtos" items={PRODUCT_TABS} />;
}
