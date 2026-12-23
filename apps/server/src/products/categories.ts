// Categorias de produto. Nome único sem diferenciar maiúsculas nem acentos;
// ninguém apaga, só desativa. Produto de categoria desativada continua nela.
import { CATEGORY_NAME_MAX_LENGTH, normalizeName, searchKey } from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';

export interface Category {
  id: number;
  name: string;
  active: boolean;
  /** Quantos produtos em linha estão nela: os mesmos que a lista da categoria mostra. */
  productCount: number;
}

interface CategoryRow {
  id: number;
  name: string;
  active: number;
  product_count: number;
}

const SELECT_CATEGORY =
  'SELECT c.id, c.name, c.active, ' +
  '(SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.active = 1) AS product_count ' +
  'FROM categories c';

function toCategory(row: CategoryRow): Category {
  return { id: row.id, name: row.name, active: row.active === 1, productCount: row.product_count };
}

export function listCategories(db: Database): Category[] {
  const rows = db
    .prepare(`${SELECT_CATEGORY} ORDER BY c.name_key`)
    .all() as unknown as CategoryRow[];
  return rows.map(toCategory);
}

export function getCategory(db: Database, id: number): Category | null {
  const row = db.prepare(`${SELECT_CATEGORY} WHERE c.id = ?`).get(id) as CategoryRow | undefined;
  return row === undefined ? null : toCategory(row);
}

function requireName(name: string): string {
  const normalized = normalizeName(name, CATEGORY_NAME_MAX_LENGTH);
  if (normalized === null) {
    throw new AppError(
      'CATEGORY_NAME_INVALID',
      `Informe um nome de categoria de 1 a ${String(CATEGORY_NAME_MAX_LENGTH)} caracteres.`,
    );
  }
  return normalized;
}

function assertNameFree(db: Database, name: string, exceptId?: number): void {
  const row = db
    .prepare('SELECT id, name FROM categories WHERE name_key = ?')
    .get(searchKey(name)) as { id: number; name: string } | undefined;
  if (row !== undefined && row.id !== exceptId) {
    throw new AppError('CATEGORY_NAME_TAKEN', `Já existe a categoria "${row.name}".`, {
      status: 409,
    });
  }
}

export function createCategory(
  db: Database,
  input: { name: string },
  actor: Actor,
  now: Date,
  ip: string | null = null,
): Category {
  const name = requireName(input.name);
  return inTransaction(db, () => {
    assertNameFree(db, name);
    const at = now.toISOString();
    const id = Number(
      db
        .prepare(
          'INSERT INTO categories (name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?)',
        )
        .run(name, searchKey(name), at, at).lastInsertRowid,
    );
    recordAudit(
      db,
      {
        actor,
        action: 'category_created',
        entity: 'category',
        entityId: id,
        details: { name },
        ip,
      },
      now,
    );
    return { id, name, active: true, productCount: 0 };
  });
}

export interface CategoryChanges {
  name?: string | undefined;
  active?: boolean | undefined;
}

export function updateCategory(
  db: Database,
  id: number,
  input: CategoryChanges,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): Category {
  const name = input.name === undefined ? undefined : requireName(input.name);
  return inTransaction(db, () => {
    const current = getCategory(db, id);
    if (current === null) {
      throw new AppError('CATEGORY_NOT_FOUND', 'Categoria não encontrada.', { status: 404 });
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (name !== undefined && name !== current.name) {
      assertNameFree(db, name, id);
      changes.name = { from: current.name, to: name };
    }
    if (input.active !== undefined && input.active !== current.active) {
      changes.active = { from: current.active, to: input.active };
    }
    if (Object.keys(changes).length === 0) return current;

    const next = { ...current, name: name ?? current.name, active: input.active ?? current.active };
    db.prepare(
      'UPDATE categories SET name = ?, name_key = ?, active = ?, updated_at = ? WHERE id = ?',
    ).run(next.name, searchKey(next.name), next.active ? 1 : 0, now.toISOString(), id);
    recordAudit(
      db,
      {
        actor,
        action: 'category_updated',
        entity: 'category',
        entityId: id,
        details: { name: next.name, changes },
        ip,
      },
      now,
    );
    return next;
  });
}
