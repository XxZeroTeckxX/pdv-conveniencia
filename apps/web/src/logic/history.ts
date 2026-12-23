// Histórico (Ajustes › Histórico): cada ação gravada no servidor vira uma frase, com
// o que mudou embaixo e o endereço do que foi mexido. Os detalhes vêm do banco como foram
// gravados na época (versões antigas inclusive): o que não for reconhecido fica de fora da
// frase, e uma ação desconhecida aparece com o código dela.
import {
  ADJUSTMENT_REASON_LABELS,
  formatBps,
  formatBRL,
  formatDate,
  formatDateTime,
  formatQuantity,
  formatUnitCost,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  RETURN_REASON_LABELS,
  USER_ROLE_LABELS,
  WEEKDAY_LABELS,
} from '@pdv/domain';
import type { AuditEntry } from '../api/types.ts';
import { differenceText } from './cash-form.ts';
import { count, storeDay } from './text.ts';

export interface HistoryText {
  what: string;
  /** O que mudou, em partes curtas. */
  details: string[];
  /** Endereço do que foi mexido, se houver. */
  link: string | null;
}

export interface HistoryNames {
  user: (id: number) => string | null;
  category: (id: number) => string | null;
}

type Data = Readonly<Record<string, unknown>>;

const asData = (value: unknown): Data =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Data) : {};
const asList = (value: unknown): Data[] => (Array.isArray(value) ? value.map(asData) : []);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const whole = (value: unknown): string | null => {
  const found = number(value);
  return found === null ? null : String(found);
};
const money = (value: unknown): string | null => {
  const cents = number(value);
  return cents === null ? null : formatBRL(cents);
};
const cost = (value: unknown): string | null => {
  const unitCost = number(value);
  if (unitCost === null) return null;
  return unitCost === 0 ? 'sem custo' : formatUnitCost(unitCost);
};
const quantity = (value: unknown): string | null => {
  const milli = number(value);
  if (milli === null) return null;
  const shown = formatQuantity(Math.abs(milli), { fractional: milli % 1000 !== 0 });
  return milli < 0 ? `−${shown}` : shown;
};
const day = (value: unknown): string | null =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? formatDate(value) : null;
const instant = (value: unknown): string | null =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? formatDateTime(value) : null;
const label = (labels: Readonly<Record<string, string>>, value: unknown): string | null =>
  typeof value === 'string' ? (labels[value] ?? value) : null;

/** "Preço: R$ 2,50 → R$ 0,50"; nada quando falta um dos lados. */
function changed(name: string, from: string | null, to: string | null): string[] {
  return from === null || to === null ? [] : [`${name}: ${from} → ${to}`];
}

/** "Coca-Cola (24), Gelo 5kg (10) e mais 3". */
function productList(lines: readonly Data[]): string {
  const shown = lines
    .slice(0, 3)
    .map((line) => `${text(line.name) ?? 'produto'} (${quantity(line.qtyMilli) ?? '?'})`);
  const rest = lines.length - shown.length;
  return rest > 0 ? `${shown.join(', ')} e mais ${String(rest)}` : shown.join(', ');
}

const settingNames: Readonly<Record<string, string>> = {
  storeHours: 'o horário da loja',
  openCashWarningMinutes: 'o aviso de caixa aberto',
  stockPolicy: 'a venda sem estoque',
  paymentFeesBps: 'as taxas do cartão',
  expiryAlertDays: 'o aviso de validade',
  exportReminderDays: 'o lembrete do Google Drive',
  backupTimes: 'os horários do backup',
};

function hours(value: unknown): string | null {
  const store = asData(value);
  if (store.open === false) return 'fechada';
  const [opens, closes] = [text(store.opensAt), text(store.closesAt)];
  return opens === null || closes === null ? null : `${opens} às ${closes}`;
}

const stockPolicies: Readonly<Record<string, string>> = {
  'allow-with-warning': 'vende com aviso',
  block: 'não vende',
};

function settingDetails(key: string, from: unknown, to: unknown): string[] {
  switch (key) {
    case 'storeHours': {
      const [before, after] = [asList(from), asList(to)];
      return WEEKDAY_LABELS.flatMap((name, index) => {
        const [old, now] = [hours(before[index]), hours(after[index])];
        return old === now ? [] : changed(name, old, now);
      });
    }
    case 'paymentFeesBps': {
      const [before, after] = [asData(from), asData(to)];
      return PAYMENT_METHODS.flatMap((method) => {
        const [old, now] = [number(before[method]), number(after[method])];
        if (old === null || now === null || old === now) return [];
        return changed(PAYMENT_METHOD_LABELS[method], formatBps(old), formatBps(now));
      });
    }
    case 'stockPolicy':
      return changed('Sem estoque', label(stockPolicies, from), label(stockPolicies, to));
    case 'backupTimes':
      return Array.isArray(from) && Array.isArray(to)
        ? changed('Horários', from.join(', '), to.join(', '))
        : [];
    case 'openCashWarningMinutes':
      return changed('Minutos de folga', whole(from), whole(to));
    case 'expiryAlertDays':
    case 'exportReminderDays':
      return changed('Dias', whole(from), whole(to));
    default:
      return [];
  }
}

function productChanges(details: Data, names: HistoryNames): string[] {
  const changes = asData(details.changes);
  const both = (field: string): [unknown, unknown] => {
    const change = asData(changes[field]);
    return [change.from, change.to];
  };
  const pair = (field: string, name: string, show: (value: unknown) => string | null): string[] => {
    if (!(field in changes)) return [];
    const [from, to] = both(field);
    return changed(name, show(from), show(to));
  };
  const codes = (list: unknown, name: string): string[] => {
    const found = asList(list).flatMap((code) => text(code.code) ?? []);
    return found.length === 0 ? [] : [`${name}: ${found.join(', ')}`];
  };
  const [, active] = both('active');
  const [, expiry] = both('tracksExpiry');
  return [
    ...pair('name', 'Nome', text),
    ...pair('priceCents', 'Preço', money),
    ...pair('refCost', 'Custo', cost),
    ...pair('categoryId', 'Categoria', (value) =>
      value === null ? 'sem categoria' : names.category(number(value) ?? 0),
    ),
    ...pair('minStockMilli', 'Avisar quando restar menos de', (value) =>
      value === null || value === 0 ? 'não avisar' : quantity(value),
    ),
    ...pair('expiryAlertDays', 'Dias de aviso da validade', (value) =>
      value === null ? 'o da loja' : whole(value),
    ),
    ...(expiry === true ? ['Passou a ter validade'] : []),
    ...(expiry === false ? ['Deixou de ter validade'] : []),
    ...(active === false ? ['Saiu de linha'] : []),
    ...(active === true ? ['Voltou a ser vendido'] : []),
    ...codes(details.codesAdded, 'Código novo'),
    ...codes(details.codesRemoved, 'Código tirado'),
    ...codes(
      asList(details.codesChanged).map((change) => change.to),
      'Código mudado',
    ),
  ];
}

function comboChanges(details: Data): string[] {
  const [before, after] = [asData(details.before), asData(details.after)];
  const groups = JSON.stringify(before.groups) !== JSON.stringify(after.groups);
  return [
    ...(before.name === after.name ? [] : changed('Nome', text(before.name), text(after.name))),
    ...(before.priceCents === after.priceCents
      ? []
      : changed('Preço', money(before.priceCents), money(after.priceCents))),
    ...(groups ? ['Mudaram os produtos'] : []),
    ...(before.active === true && after.active === false ? ['Deixou de valer'] : []),
    ...(before.active === false && after.active === true ? ['Voltou a valer'] : []),
  ];
}

const present = (parts: readonly (string | null)[]): string[] =>
  parts.filter((part) => part !== null);

/** "neste computador" para o próprio servidor, senão o endereço do outro. */
function computer(ip: string | null): string | null {
  if (ip === null) return null;
  return ip === '127.0.0.1' || ip === '::1' ? 'no computador do servidor' : `no computador ${ip}`;
}

const page = (area: string, id: string | null): string | null =>
  id === null ? null : `/${area}/${id}`;

export function historyText(entry: AuditEntry, names: HistoryNames): HistoryText {
  const details = asData(entry.details);
  const id = entry.entityId;
  const named = text(details.name);
  const say = (
    what: string,
    parts: readonly (string | null)[] = [],
    link: string | null = null,
  ): HistoryText => ({ what, details: present(parts), link });
  const userName = (): string => names.user(Number(id)) ?? 'um usuário';
  const cashDay = (): string => day(details.businessDate) ?? '';
  const takenOut = number(details.withdrawalCents);

  switch (entry.action) {
    case 'setup_admin_created':
      return say('Fez o primeiro acesso ao sistema');
    case 'login':
      return say('Entrou', [computer(entry.ip)]);
    case 'login_failed':
      return say('Errou o PIN', [computer(entry.ip)]);
    case 'login_locked':
      return say('Errou o PIN 5 vezes e teve que esperar', [computer(entry.ip)]);
    case 'logout':
      return say('Saiu', [computer(entry.ip)]);
    case 'user_created':
      return say(`Criou o usuário ${named ?? ''}`, [label(USER_ROLE_LABELS, details.role)]);
    case 'user_updated': {
      const change = (field: string): Data => asData(details[field]);
      const active = change('active').to;
      return say(`Mudou o usuário ${userName()}`, [
        ...changed('Nome', text(change('name').from), text(change('name').to)),
        ...changed(
          'Acesso',
          label(USER_ROLE_LABELS, change('role').from),
          label(USER_ROLE_LABELS, change('role').to),
        ),
        active === false ? 'Não entra mais no sistema' : null,
        active === true ? 'Voltou a entrar no sistema' : null,
      ]);
    }
    case 'pin_reset':
      return say(`Criou um PIN novo para ${userName()}`);
    case 'pin_changed':
      return say('Trocou o próprio PIN');
    case 'pin_change_failed':
      return say('Errou o PIN atual ao trocar o PIN', [computer(entry.ip)]);
    case 'settings_changed': {
      const key = text(details.key) ?? '';
      return say(
        `Mudou ${settingNames[key] ?? 'um ajuste'}`,
        settingDetails(key, details.from, details.to),
      );
    }
    case 'backup_created':
      return say('Fez uma cópia de segurança');
    case 'export_downloaded':
      return say('Baixou a cópia para o Google Drive', [id]);
    case 'restore_completed': {
      const when = instant(details.packageCreatedAt);
      return say(when === null ? 'Restaurou uma cópia' : `Restaurou a cópia de ${when}`);
    }
    case 'category_created':
      return say(`Criou a categoria ${named ?? ''}`, [], '/produtos/categorias');
    case 'category_updated': {
      const changes = asData(details.changes);
      const [name, active] = [asData(changes.name), asData(changes.active)];
      return say(
        `Mudou a categoria ${named ?? ''}`,
        [
          ...changed('Nome', text(name.from), text(name.to)),
          active.to === false ? 'Fora de uso' : null,
          active.to === true ? 'Voltou a ser usada' : null,
        ],
        '/produtos/categorias',
      );
    }
    case 'product_created':
      return say(
        `Cadastrou ${named ?? 'um produto'}`,
        [
          money(details.priceCents) === null ? null : `Preço: ${money(details.priceCents) ?? ''}`,
          details.refCost === 0 ? 'Sem custo' : null,
          number(details.refCost) ? `Custo: ${cost(details.refCost) ?? ''}` : null,
        ],
        page('produtos', id),
      );
    case 'product_updated':
      return say(
        `Mudou ${named ?? 'um produto'}`,
        productChanges(details, names),
        page('produtos', id),
      );
    case 'stock_entry_created': {
      const lines = asList(details.lines);
      const total = lines.reduce((sum, line) => sum + (number(line.totalCostCents) ?? 0), 0);
      return say(
        `Recebeu mercadoria: ${count(lines.length, 'produto', 'produtos')}, ${formatBRL(total)}`,
        [productList(lines), text(details.note)],
        page('entradas', id),
      );
    }
    case 'stock_entry_reversed':
      return say(
        'Desfez o recebimento de mercadoria',
        [productList(asList(details.lines))],
        page('entradas', id),
      );
    case 'stock_adjusted': {
      const qty = number(details.qtyMilli);
      return say(
        `Deu baixa em ${qty === null ? '' : `${quantity(-qty) ?? ''} `}${named ?? 'produto'}`,
        [label(ADJUSTMENT_REASON_LABELS, details.reason), text(details.note)],
        page('produtos', id),
      );
    }
    case 'stock_counted':
      return say(
        `Corrigiu a quantidade de ${named ?? 'um produto'}`,
        [
          ...changed(
            'Estoque',
            quantity(details.previousQtyMilli),
            quantity(details.countedQtyMilli),
          ),
          text(details.note),
        ],
        page('produtos', id),
      );
    case 'cash_opened':
      return say(
        `Abriu o caixa de ${cashDay()}`,
        [`Troco inicial: ${money(details.openingFloatCents) ?? '?'}`],
        page('caixa', id),
      );
    case 'cash_opening_corrected':
      return say(
        `Corrigiu o troco inicial do caixa de ${cashDay()}`,
        changed('Troco inicial', money(details.previousCents), money(details.openingFloatCents)),
        page('caixa', id),
      );
    case 'cash_closed': {
      const difference = number(details.differenceCents);
      return say(
        `Fechou o caixa de ${cashDay()}`,
        [
          `Contado: ${money(details.countedCashCents) ?? '?'}`,
          difference === null ? null : differenceText(difference),
        ],
        page('caixa', id),
      );
    }
    case 'cash_reopened':
      return say(
        `Reabriu o caixa de ${cashDay()}`,
        [takenOut === 0 || takenOut === null ? null : `Tirado da gaveta: ${formatBRL(takenOut)}`],
        page('caixa', id),
      );
    case 'cash_withdrawal':
      return say(
        `Retirou ${money(details.amountCents) ?? 'dinheiro'} do caixa`,
        [text(details.reason)],
        page('caixa', whole(details.cashSessionId)),
      );
    case 'cash_supply':
      return say(
        `Colocou ${money(details.amountCents) ?? 'dinheiro'} no caixa`,
        [text(details.reason)],
        page('caixa', whole(details.cashSessionId)),
      );
    case 'cash_movement_reversed':
      return say(
        details.type === 'supply'
          ? `Desfez o dinheiro colocado no caixa: ${money(details.amountCents) ?? '?'}`
          : `Desfez a retirada do caixa: ${money(details.amountCents) ?? '?'}`,
        [text(details.reason)],
        page('caixa', whole(details.cashSessionId)),
      );
    case 'sale_cancelled':
    case 'sale_returned':
      return say(
        entry.action === 'sale_cancelled'
          ? `Cancelou a venda nº ${id ?? ''}`
          : `Registrou devolução da venda nº ${id ?? ''}`,
        [
          money(details.refundCents) === null
            ? null
            : `Devolvido: ${money(details.refundCents) ?? ''}`,
          label(RETURN_REASON_LABELS, details.reason),
          text(details.note),
        ],
        page('vendas', id),
      );
    case 'promotion_created':
      return say(
        `Criou o combo ${named ?? ''}`,
        [money(details.priceCents) === null ? null : `Preço: ${money(details.priceCents) ?? ''}`],
        page('combos', id),
      );
    case 'promotion_updated':
      return say(
        `Mudou o combo ${text(asData(details.after).name) ?? ''}`,
        comboChanges(details),
        page('combos', id),
      );
    default:
      // De uma versão mais nova: o código é melhor que nada.
      return say(entry.action);
  }
}

export interface HistoryDay {
  day: string;
  entries: AuditEntry[];
}

/** Do mais novo para o mais antigo, um grupo por dia. */
export function byDay(entries: readonly AuditEntry[]): HistoryDay[] {
  const days: HistoryDay[] = [];
  for (const entry of entries) {
    const date = storeDay(entry.at);
    const last = days.at(-1);
    if (last?.day === date) last.entries.push(entry);
    else days.push({ day: date, entries: [entry] });
  }
  return days;
}
