// Cadastro de ofertas. Hoje, combos: grupos de itens (quantidade e um ou
// mais produtos que servem) por um preço fechado; ativo ou não (sem datas, resposta do
// usuário). O administrador e os donos cadastram e mudam; cada mudança vai para a auditoria.
import {
  comboNormalPriceRange,
  comboParamsSchema,
  comboProblem,
  promotionNameKey,
  type Promotion,
  type PromotionGroup,
  type PromotionType,
} from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { requestClientId } from '../request-ids.ts';

export interface ComboSaveInput {
  name: string;
  priceCents: number;
  groups: PromotionGroup[];
  active?: boolean | undefined;
  /** Combo novo: o mesmo em toda tentativa de salvar. */
  clientId?: string | null | undefined;
  /** Combo existente: o `updatedAt` que a tela abriu. Se mudou depois, não grava. */
  openedAt?: string | undefined;
}

export interface PromotionView {
  id: number;
  type: PromotionType;
  name: string;
  active: boolean;
  priceCents: number;
  groups: {
    qtyMilli: number;
    products: { id: number; name: string; priceCents: number; active: boolean }[];
  }[];
  /** Quanto sairia sem desconto pelos preços de hoje, do mais barato ao mais caro. */
  normalRange: { minCents: number; maxCents: number } | null;
  createdAt: string;
  updatedAt: string;
}

interface PromotionRow {
  id: number;
  type: PromotionType;
  name: string;
  active: number;
  params: string;
  created_at: string;
  updated_at: string;
}

interface GroupRow {
  promotion_id: number;
  group_id: number;
  position: number;
  qty_milli: number;
  product_id: number | null;
  product_name: string | null;
  price_cents: number | null;
  product_active: number | null;
}

function groupsOf(db: Database, ids: readonly number[]): Map<number, GroupRow[]> {
  const result = new Map<number, GroupRow[]>();
  if (ids.length === 0) return result;
  const rows = db
    .prepare(
      'SELECT g.promotion_id, g.id AS group_id, g.position, g.qty_milli, p.id AS product_id, ' +
        'p.name AS product_name, p.price_cents, p.active AS product_active ' +
        'FROM promotion_groups g LEFT JOIN promotion_group_products gp ON gp.group_id = g.id ' +
        'LEFT JOIN products p ON p.id = gp.product_id ' +
        `WHERE g.promotion_id IN (${ids.map(() => '?').join(', ')}) ` +
        'ORDER BY g.promotion_id, g.position, p.search_name, p.id',
    )
    .all(...ids) as unknown as GroupRow[];
  for (const row of rows) {
    const list = result.get(row.promotion_id);
    if (list === undefined) result.set(row.promotion_id, [row]);
    else list.push(row);
  }
  return result;
}

function priceOf(row: PromotionRow): number {
  const parsed = comboParamsSchema.safeParse(JSON.parse(row.params));
  return parsed.success ? parsed.data.priceCents : 0;
}

function toView(row: PromotionRow, groupRows: readonly GroupRow[]): PromotionView {
  const groups: PromotionView['groups'] = [];
  let current: number | null = null;
  for (const item of groupRows) {
    if (item.group_id !== current) {
      groups.push({ qtyMilli: item.qty_milli, products: [] });
      current = item.group_id;
    }
    if (item.product_id !== null) {
      groups.at(-1)?.products.push({
        id: item.product_id,
        name: item.product_name ?? '',
        priceCents: item.price_cents ?? 0,
        active: item.product_active === 1,
      });
    }
  }
  const prices = new Map(
    groups.flatMap((group) => group.products.map((p) => [p.id, p.priceCents])),
  );
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    active: row.active === 1,
    priceCents: priceOf(row),
    groups,
    normalRange: comboNormalPriceRange(
      groups.map((group) => ({
        qtyMilli: group.qtyMilli,
        productIds: group.products.map((product) => product.id),
      })),
      (id) => prices.get(id) ?? null,
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const COLUMNS = 'id, type, name, active, params, created_at, updated_at';

/** Ofertas para a tela de cadastro, as ativas primeiro, por nome. */
export function listPromotions(db: Database, status: 'active' | 'all' = 'all'): PromotionView[] {
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} FROM promotions ${status === 'active' ? 'WHERE active = 1 ' : ''}` +
        'ORDER BY active DESC, name_key, id',
    )
    .all() as unknown as PromotionRow[];
  const groups = groupsOf(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => toView(row, groups.get(row.id) ?? []));
}

export function getPromotion(db: Database, id: number): PromotionView | null {
  const row = db.prepare(`SELECT ${COLUMNS} FROM promotions WHERE id = ?`).get(id) as
    PromotionRow | undefined;
  return row === undefined ? null : toView(row, groupsOf(db, [row.id]).get(row.id) ?? []);
}

function requirePromotion(db: Database, id: number): PromotionView {
  const view = getPromotion(db, id);
  if (view === null) {
    throw new AppError('PROMOTION_NOT_FOUND', 'Combo não encontrado.', { status: 404 });
  }
  return view;
}

/** As ofertas ativas, como o motor do domínio as usa (catálogo do caixa e finalização). */
export function activePromotions(db: Database): Promotion[] {
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM promotions WHERE active = 1 ORDER BY id`)
    .all() as unknown as PromotionRow[];
  const groups = groupsOf(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => {
    const byGroup = new Map<number, { qtyMilli: number; productIds: number[] }>();
    for (const item of groups.get(row.id) ?? []) {
      const group = byGroup.get(item.group_id) ?? { qtyMilli: item.qty_milli, productIds: [] };
      if (item.product_id !== null) group.productIds.push(item.product_id);
      byGroup.set(item.group_id, group);
    }
    return {
      id: row.id,
      type: row.type,
      name: row.name,
      active: true,
      params: { priceCents: priceOf(row) },
      groups: [...byGroup.values()],
    };
  });
}

function validate(db: Database, input: ComboSaveInput): ComboSaveInput & { name: string } {
  const name = input.name.trim().replace(/\s+/g, ' ');
  const problem = comboProblem({ ...input, name });
  if (problem !== null) throw new AppError('PROMOTION_INVALID', problem);
  const ids = [...new Set(input.groups.flatMap((group) => group.productIds))];
  const found = db
    .prepare(`SELECT id FROM products WHERE id IN (${ids.map(() => '?').join(', ')})`)
    .all(...ids) as { id: number }[];
  if (found.length !== ids.length) {
    throw new AppError('PROMOTION_PRODUCT_NOT_FOUND', 'Um dos produtos do combo não existe.');
  }
  return { ...input, name };
}

function assertNameFree(db: Database, name: string, exceptId: number | null): void {
  const row = db
    .prepare('SELECT id FROM promotions WHERE name_key = ?')
    .get(promotionNameKey(name)) as { id: number } | undefined;
  if (row !== undefined && row.id !== exceptId) {
    throw new AppError('PROMOTION_NAME_TAKEN', `Já existe um combo chamado "${name}".`, {
      status: 409,
    });
  }
}

function writeGroups(db: Database, promotionId: number, groups: readonly PromotionGroup[]): void {
  const insertGroup = db.prepare(
    'INSERT INTO promotion_groups (promotion_id, position, qty_milli) VALUES (?, ?, ?)',
  );
  const insertProduct = db.prepare(
    'INSERT INTO promotion_group_products (group_id, product_id) VALUES (?, ?)',
  );
  groups.forEach((group, index) => {
    const groupId = Number(insertGroup.run(promotionId, index + 1, group.qtyMilli).lastInsertRowid);
    for (const productId of group.productIds) insertProduct.run(groupId, productId);
  });
}

function summary(input: ComboSaveInput): Record<string, unknown> {
  return {
    name: input.name,
    priceCents: input.priceCents,
    active: input.active ?? true,
    groups: input.groups.map((group) => ({
      qtyMilli: group.qtyMilli,
      productIds: group.productIds,
    })),
  };
}

export function createCombo(
  db: Database,
  input: ComboSaveInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): PromotionView {
  const valid = validate(db, input);
  const clientId = requestClientId(input.clientId, 'PROMOTION_REQUEST_INVALID');
  return inTransaction(db, () => {
    // Reenvio depois de a resposta se perder: é o mesmo combo, com o que está na tela
    // agora. Se alguém já mexeu nele, fica como está.
    const saved =
      clientId === null
        ? undefined
        : (db.prepare('SELECT id FROM promotions WHERE client_id = ?').get(clientId) as
            { id: number } | undefined);
    if (saved !== undefined) {
      const view = requirePromotion(db, saved.id);
      return view.updatedAt === view.createdAt
        ? updateCombo(db, saved.id, { ...input, openedAt: undefined }, actor, now, ip)
        : view;
    }
    assertNameFree(db, valid.name, null);
    const at = now.toISOString();
    const id = Number(
      db
        .prepare(
          'INSERT INTO promotions (type, name, name_key, active, params, created_at, updated_at, ' +
            "client_id) VALUES ('combo', ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          valid.name,
          promotionNameKey(valid.name),
          (valid.active ?? true) ? 1 : 0,
          JSON.stringify({ priceCents: valid.priceCents }),
          at,
          at,
          clientId,
        ).lastInsertRowid,
    );
    writeGroups(db, id, valid.groups);
    recordAudit(
      db,
      {
        actor,
        action: 'promotion_created',
        entity: 'promotion',
        entityId: id,
        details: summary(valid),
        ip,
      },
      now,
    );
    return requirePromotion(db, id);
  });
}

export function updateCombo(
  db: Database,
  id: number,
  input: ComboSaveInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): PromotionView {
  const valid = validate(db, input);
  return inTransaction(db, () => {
    const before = requirePromotion(db, id);
    // Mudou em outro computador com esta tela aberta: gravar tudo desfaria a mudança.
    if (input.openedAt !== undefined && input.openedAt !== before.updatedAt) {
      throw new AppError(
        'PROMOTION_CHANGED',
        'Este combo mudou em outro lugar com esta tela aberta. Abra de novo e confira.',
        { status: 409, details: { promotion: before } },
      );
    }
    assertNameFree(db, valid.name, id);
    db.prepare(
      'UPDATE promotions SET name = ?, name_key = ?, active = ?, params = ?, updated_at = ? WHERE id = ?',
    ).run(
      valid.name,
      promotionNameKey(valid.name),
      (valid.active ?? before.active) ? 1 : 0,
      JSON.stringify({ priceCents: valid.priceCents }),
      now.toISOString(),
      id,
    );
    db.prepare(
      'DELETE FROM promotion_group_products WHERE group_id IN (SELECT id FROM promotion_groups WHERE promotion_id = ?)',
    ).run(id);
    db.prepare('DELETE FROM promotion_groups WHERE promotion_id = ?').run(id);
    writeGroups(db, id, valid.groups);
    recordAudit(
      db,
      {
        actor,
        action: 'promotion_updated',
        entity: 'promotion',
        entityId: id,
        details: {
          before: summary({
            name: before.name,
            priceCents: before.priceCents,
            active: before.active,
            groups: before.groups.map((group) => ({
              qtyMilli: group.qtyMilli,
              productIds: group.products.map((product) => product.id),
            })),
          }),
          after: summary({ ...valid, active: valid.active ?? before.active }),
        },
        ip,
      },
      now,
    );
    return requirePromotion(db, id);
  });
}
