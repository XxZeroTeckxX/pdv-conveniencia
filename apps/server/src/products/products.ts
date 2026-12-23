// Produtos: cadastro com vários códigos, histórico de preço
// e auditoria. Ninguém apaga produto: sair de linha é desativar, e o produto inativo
// continua dono dos códigos dele.
import {
  checkCode,
  formatQuantity,
  MAX_EXPIRY_ALERT_DAYS,
  MAX_MIN_STOCK_MILLI,
  MAX_PACK_FACTOR_MILLI,
  MAX_PRICE_CENTS,
  MAX_UNIT_COST,
  MILLI_PER_UNIT,
  normalizeName,
  PACK_LABEL_MAX_LENGTH,
  packPriceCents,
  PRODUCT_NAME_MAX_LENGTH,
  searchKey,
  type CodeKind,
} from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';
import { requestClientId } from '../request-ids.ts';
import { giveCostToCounted } from '../stock/adjustments.ts';

/** Máximo de códigos num produto (unidade, fardos, códigos antigos do fornecedor…). */
export const MAX_CODES_PER_PRODUCT = 20;

export interface ProductCode {
  code: string;
  kind: CodeKind;
  factorMilli: number;
  label: string | null;
  ownPriceCents: number | null;
  /** O preço que vale para esta embalagem: o próprio ou fator × preço da unidade. */
  priceCents: number;
}

export interface Product {
  id: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  categoryActive: boolean | null;
  unit: 'UN';
  priceCents: number;
  /** Custo de referência unitário, em centésimos de centavo. */
  refCost: number;
  minStockMilli: number;
  tracksExpiry: boolean;
  /** Vazio = o alerta padrão das configurações. */
  expiryAlertDays: number | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  codes: ProductCode[];
}

export interface CodeInput {
  code: string;
  factorMilli: number;
  label?: string | null | undefined;
  ownPriceCents?: number | null | undefined;
}

/** O produto inteiro, como sai do formulário (criar e salvar usam o mesmo formato). */
export interface ProductInput {
  name: string;
  categoryId: number | null;
  priceCents: number;
  refCost: number;
  minStockMilli: number;
  tracksExpiry: boolean;
  expiryAlertDays: number | null;
  active?: boolean | undefined;
  codes: CodeInput[];
  /** Códigos de barras fora do padrão que a pessoa confirmou que quer salvar. */
  confirmedCodes?: string[] | undefined;
  /** Produto novo: o mesmo em toda tentativa de salvar. */
  clientId?: string | null | undefined;
  /** Produto existente: o `updatedAt` que a tela abriu. Se mudou depois, não grava. */
  openedAt?: string | undefined;
}

interface ProductRow {
  id: number;
  name: string;
  category_id: number | null;
  category_name: string | null;
  category_active: number | null;
  price_cents: number;
  ref_cost: number;
  min_stock_milli: number;
  tracks_expiry: number;
  expiry_alert_days: number | null;
  active: number;
  created_at: string;
  updated_at: string;
}

interface CodeRow {
  product_id: number;
  code: string;
  kind: CodeKind;
  factor_milli: number;
  label: string | null;
  own_price_cents: number | null;
}

const SELECT_PRODUCT =
  'SELECT p.id, p.name, p.category_id, c.name AS category_name, c.active AS category_active, ' +
  'p.price_cents, p.ref_cost, p.min_stock_milli, p.tracks_expiry, p.expiry_alert_days, ' +
  'p.active, p.created_at, p.updated_at ' +
  'FROM products p LEFT JOIN categories c ON c.id = p.category_id';

const SELECT_CODES =
  'SELECT product_id, code, kind, factor_milli, label, own_price_cents FROM product_codes';

function toCode(row: CodeRow, unitPriceCents: number): ProductCode {
  return {
    code: row.code,
    kind: row.kind,
    factorMilli: row.factor_milli,
    label: row.label,
    ownPriceCents: row.own_price_cents,
    priceCents: packPriceCents(unitPriceCents, row.factor_milli, row.own_price_cents),
  };
}

/** Unidade primeiro, depois as embalagens maiores; dentro delas, pelo código. */
function sortCodes(codes: ProductCode[]): ProductCode[] {
  return codes.sort((a, b) => a.factorMilli - b.factorMilli || a.code.localeCompare(b.code));
}

function toProduct(row: ProductRow, codes: CodeRow[]): Product {
  return {
    id: row.id,
    name: row.name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    categoryActive: row.category_active === null ? null : row.category_active === 1,
    unit: 'UN',
    priceCents: row.price_cents,
    refCost: row.ref_cost,
    minStockMilli: row.min_stock_milli,
    tracksExpiry: row.tracks_expiry === 1,
    expiryAlertDays: row.expiry_alert_days,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    codes: sortCodes(codes.map((code) => toCode(code, row.price_cents))),
  };
}

export function getProduct(db: Database, id: number): Product | null {
  const row = db.prepare(`${SELECT_PRODUCT} WHERE p.id = ?`).get(id) as ProductRow | undefined;
  if (row === undefined) return null;
  const codes = db.prepare(`${SELECT_CODES} WHERE product_id = ?`).all(id) as unknown as CodeRow[];
  return toProduct(row, codes);
}

function requireProduct(db: Database, id: number): Product {
  const product = getProduct(db, id);
  if (product === null) {
    throw new AppError('PRODUCT_NOT_FOUND', 'Produto não encontrado.', { status: 404 });
  }
  return product;
}

/** O produto de um código (de barras ou interno), como o leitor manda; ativo ou não. */
export function findProductByCode(
  db: Database,
  rawCode: string,
): { product: Product; code: ProductCode } | null {
  const checked = checkCode(rawCode);
  if (!checked.ok) return null;
  const row = db
    .prepare('SELECT product_id FROM product_codes WHERE code = ?')
    .get(checked.code) as { product_id: number } | undefined;
  if (row === undefined) return null;
  const product = getProduct(db, row.product_id);
  const code = product?.codes.find((item) => item.code === checked.code);
  return product && code ? { product, code } : null;
}

// ---------------------------------------------------------------------------------------
// Validação

interface ValidCode {
  code: string;
  kind: CodeKind;
  factorMilli: number;
  label: string | null;
  ownPriceCents: number | null;
  warning: string | null;
}

interface ValidProduct {
  name: string;
  categoryId: number | null;
  priceCents: number;
  refCost: number;
  minStockMilli: number;
  tracksExpiry: boolean;
  expiryAlertDays: number | null;
  active: boolean;
  codes: ValidCode[];
}

function isIntegerBetween(value: number, min: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function invalid(code: string, message: string): AppError {
  return new AppError(code, message);
}

function validateCode(input: CodeInput): ValidCode {
  const checked = checkCode(input.code);
  if (!checked.ok) throw invalid('CODE_INVALID', `Código "${input.code}": ${checked.message}`);
  const where = `Código ${checked.code}`;
  if (
    !isIntegerBetween(input.factorMilli, MILLI_PER_UNIT, MAX_PACK_FACTOR_MILLI) ||
    input.factorMilli % MILLI_PER_UNIT !== 0
  ) {
    throw invalid(
      'PACK_FACTOR_INVALID',
      `${where}: a embalagem tem de 1 a ${String(MAX_PACK_FACTOR_MILLI / MILLI_PER_UNIT)} unidades inteiras.`,
    );
  }
  let label: string | null = null;
  if (input.label !== undefined && input.label !== null && input.label.trim() !== '') {
    label = normalizeName(input.label, PACK_LABEL_MAX_LENGTH);
    if (label === null) {
      throw invalid(
        'PACK_LABEL_INVALID',
        `${where}: o nome da embalagem tem no máximo ${String(PACK_LABEL_MAX_LENGTH)} caracteres.`,
      );
    }
  }
  const ownPriceCents = input.ownPriceCents ?? null;
  if (ownPriceCents !== null) {
    if (input.factorMilli === MILLI_PER_UNIT) {
      throw invalid(
        'PACK_PRICE_INVALID',
        `${where}: preço próprio só para embalagem com mais de uma unidade; a unidade usa o preço do produto.`,
      );
    }
    if (!isIntegerBetween(ownPriceCents, 1, MAX_PRICE_CENTS)) {
      throw invalid('PACK_PRICE_INVALID', `${where}: preço da embalagem inválido.`);
    }
  }
  return {
    code: checked.code,
    kind: checked.kind,
    factorMilli: input.factorMilli,
    label,
    ownPriceCents,
    warning: checked.warning,
  };
}

function validateProduct(input: ProductInput): ValidProduct {
  const name = normalizeName(input.name, PRODUCT_NAME_MAX_LENGTH);
  if (name === null) {
    throw invalid(
      'PRODUCT_NAME_INVALID',
      `Informe o nome do produto (até ${String(PRODUCT_NAME_MAX_LENGTH)} caracteres).`,
    );
  }
  if (!isIntegerBetween(input.priceCents, 1, MAX_PRICE_CENTS)) {
    throw invalid('PRICE_INVALID', 'Informe um preço de venda maior que zero (até R$ 100.000,00).');
  }
  if (!isIntegerBetween(input.refCost, 0, MAX_UNIT_COST)) {
    throw invalid('COST_INVALID', 'Custo inválido.');
  }
  if (
    !isIntegerBetween(input.minStockMilli, 0, MAX_MIN_STOCK_MILLI) ||
    input.minStockMilli % MILLI_PER_UNIT !== 0
  ) {
    throw invalid(
      'MIN_STOCK_INVALID',
      `O aviso de acabando é um número inteiro, até ${formatQuantity(MAX_MIN_STOCK_MILLI)} unidades.`,
    );
  }
  if (
    input.expiryAlertDays !== null &&
    !isIntegerBetween(input.expiryAlertDays, 1, MAX_EXPIRY_ALERT_DAYS)
  ) {
    throw invalid(
      'EXPIRY_ALERT_INVALID',
      `O aviso de validade vai de 1 a ${String(MAX_EXPIRY_ALERT_DAYS)} dias antes.`,
    );
  }
  if (input.codes.length > MAX_CODES_PER_PRODUCT) {
    throw invalid(
      'TOO_MANY_CODES',
      `Um produto tem no máximo ${String(MAX_CODES_PER_PRODUCT)} códigos.`,
    );
  }
  const codes = input.codes.map(validateCode);
  const seen = new Set<string>();
  for (const { code } of codes) {
    if (seen.has(code)) throw invalid('CODE_DUPLICATED', `O código ${code} aparece duas vezes.`);
    seen.add(code);
  }
  return {
    name,
    categoryId: input.categoryId,
    priceCents: input.priceCents,
    refCost: input.refCost,
    minStockMilli: input.minStockMilli,
    tracksExpiry: input.tracksExpiry,
    expiryAlertDays: input.tracksExpiry ? input.expiryAlertDays : null,
    active: input.active ?? true,
    codes,
  };
}

/** Categoria precisa existir; categoria desativada só vale se o produto já estava nela. */
function assertCategory(db: Database, categoryId: number | null, currentId: number | null): void {
  if (categoryId === null || categoryId === currentId) return;
  const row = db.prepare('SELECT active FROM categories WHERE id = ?').get(categoryId) as
    { active: number } | undefined;
  if (row === undefined) {
    throw new AppError('CATEGORY_NOT_FOUND', 'Categoria não encontrada.', { status: 404 });
  }
  if (row.active !== 1) {
    throw new AppError('CATEGORY_INACTIVE', 'Essa categoria está fora de uso: escolha outra.');
  }
}

/** Nenhum dos códigos pode ser de outro produto (ativo ou não). */
function assertCodesFree(db: Database, codes: ValidCode[], productId: number | null): void {
  const lookup = db.prepare(
    'SELECT pc.product_id, p.name, p.active FROM product_codes pc ' +
      'JOIN products p ON p.id = pc.product_id WHERE pc.code = ?',
  );
  for (const { code } of codes) {
    const owner = lookup.get(code) as
      { product_id: number; name: string; active: number } | undefined;
    if (owner !== undefined && owner.product_id !== productId) {
      const inactive = owner.active === 1 ? '' : ' (fora de linha)';
      throw new AppError(
        'CODE_TAKEN',
        `O código ${code} já é do produto "${owner.name}"${inactive}.`,
        { status: 409, details: { code, productId: owner.product_id, productName: owner.name } },
      );
    }
  }
}

/**
 * Código de barras fora do padrão só entra com a confirmação da pessoa. Vale para
 * os códigos novos no produto: os que já estavam foram confirmados quando entraram.
 */
function acceptedWarnings(
  codes: ValidCode[],
  previous: ReadonlySet<string>,
  confirmed: readonly string[] | undefined,
): { code: string; warning: string }[] {
  const confirmedSet = new Set(
    (confirmed ?? []).map((code) => checkCode(code)).flatMap((c) => (c.ok ? [c.code] : [])),
  );
  const warned = codes.flatMap((code) =>
    code.warning !== null && !previous.has(code.code)
      ? [{ code: code.code, warning: code.warning }]
      : [],
  );
  const pending = warned.filter((item) => !confirmedSet.has(item.code));
  if (pending.length > 0) {
    throw new AppError(
      'CODE_NEEDS_CONFIRMATION',
      pending.map((item) => `${item.code}: ${item.warning}`).join(' '),
      { status: 409, details: { codes: pending } },
    );
  }
  return warned;
}

// ---------------------------------------------------------------------------------------
// Gravação

function insertCode(db: Database, productId: number, code: ValidCode, at: string): void {
  db.prepare(
    'INSERT INTO product_codes (product_id, code, kind, factor_milli, label, own_price_cents, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(productId, code.code, code.kind, code.factorMilli, code.label, code.ownPriceCents, at);
}

type PriceField = 'price' | 'cost' | 'pack_price';

function recordPrice(
  db: Database,
  productId: number,
  field: PriceField,
  code: string | null,
  oldValue: number | null,
  newValue: number | null,
  actor: Actor,
  at: string,
): void {
  db.prepare(
    'INSERT INTO price_history (product_id, field, code, old_value, new_value, user_id, actor, at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(productId, field, code, oldValue, newValue, actor.userId, actor.name, at);
}

function codeSummary(code: ValidCode | ProductCode): Record<string, unknown> {
  return {
    code: code.code,
    factorMilli: code.factorMilli,
    label: code.label,
    ownPriceCents: code.ownPriceCents,
  };
}

function findByClientId(db: Database, clientId: string): Product | undefined {
  const row = db.prepare('SELECT id FROM products WHERE client_id = ?').get(clientId) as
    { id: number } | undefined;
  return row === undefined ? undefined : requireProduct(db, row.id);
}

export function createProduct(
  db: Database,
  input: ProductInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): Product {
  const product = validateProduct(input);
  const clientId = requestClientId(input.clientId, 'PRODUCT_REQUEST_INVALID');
  return inTransaction(db, () => {
    // Reenvio depois de a resposta se perder: é o mesmo produto, com o que está
    // digitado agora. Se alguém já mexeu nele, fica como está.
    const saved = clientId === null ? undefined : findByClientId(db, clientId);
    if (saved !== undefined) {
      return saved.updatedAt === saved.createdAt
        ? updateProduct(db, saved.id, { ...input, openedAt: undefined }, actor, now, ip)
        : saved;
    }
    assertCategory(db, product.categoryId, null);
    assertCodesFree(db, product.codes, null);
    const warnings = acceptedWarnings(product.codes, new Set(), input.confirmedCodes);
    const at = now.toISOString();
    const id = Number(
      db
        .prepare(
          'INSERT INTO products (name, search_name, category_id, price_cents, ref_cost, ' +
            'min_stock_milli, tracks_expiry, expiry_alert_days, active, created_at, updated_at, ' +
            'client_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          product.name,
          searchKey(product.name),
          product.categoryId,
          product.priceCents,
          product.refCost,
          product.minStockMilli,
          product.tracksExpiry ? 1 : 0,
          product.expiryAlertDays,
          product.active ? 1 : 0,
          at,
          at,
          clientId,
        ).lastInsertRowid,
    );
    for (const code of product.codes) insertCode(db, id, code, at);

    recordPrice(db, id, 'price', null, null, product.priceCents, actor, at);
    recordPrice(db, id, 'cost', null, null, product.refCost, actor, at);
    for (const code of product.codes) {
      if (code.ownPriceCents !== null) {
        recordPrice(db, id, 'pack_price', code.code, null, code.ownPriceCents, actor, at);
      }
    }
    recordAudit(
      db,
      {
        actor,
        action: 'product_created',
        entity: 'product',
        entityId: id,
        details: {
          name: product.name,
          priceCents: product.priceCents,
          refCost: product.refCost,
          codes: product.codes.map(codeSummary),
          ...(warnings.length > 0 ? { acceptedWarnings: warnings } : {}),
        },
        ip,
      },
      now,
    );
    return requireProduct(db, id);
  });
}

type Change = { from: unknown; to: unknown };

export function updateProduct(
  db: Database,
  id: number,
  input: ProductInput,
  actor: Actor,
  now: Date,
  ip: string | null = null,
): Product {
  const next = validateProduct(input);
  return inTransaction(db, () => {
    const current = requireProduct(db, id);
    // Mudou em outro computador com esta tela aberta: gravar o formulário inteiro desfaria, sem
    // avisar, o preço ou o custo novo. A tela junta as duas mudanças e salva de novo.
    if (input.openedAt !== undefined && input.openedAt !== current.updatedAt) {
      throw new AppError(
        'PRODUCT_CHANGED',
        'Este produto mudou em outro lugar com esta tela aberta. Abra de novo e confira.',
        { status: 409, details: { product: current } },
      );
    }
    assertCategory(db, next.categoryId, current.categoryId);
    assertCodesFree(db, next.codes, id);
    const previousCodes = new Map(current.codes.map((code) => [code.code, code]));
    const warnings = acceptedWarnings(
      next.codes,
      new Set(previousCodes.keys()),
      input.confirmedCodes,
    );

    const changes: Record<string, Change> = {};
    const compare = (field: string, from: unknown, to: unknown): void => {
      if (from !== to) changes[field] = { from, to };
    };
    compare('name', current.name, next.name);
    compare('categoryId', current.categoryId, next.categoryId);
    compare('priceCents', current.priceCents, next.priceCents);
    compare('refCost', current.refCost, next.refCost);
    compare('minStockMilli', current.minStockMilli, next.minStockMilli);
    compare('tracksExpiry', current.tracksExpiry, next.tracksExpiry);
    compare('expiryAlertDays', current.expiryAlertDays, next.expiryAlertDays);
    compare('active', current.active, next.active);

    const nextCodes = new Map(next.codes.map((code) => [code.code, code]));
    const added = next.codes.filter((code) => !previousCodes.has(code.code));
    const removed = current.codes.filter((code) => !nextCodes.has(code.code));
    const changed = next.codes.filter((code) => {
      const before = previousCodes.get(code.code);
      return (
        before !== undefined &&
        (before.factorMilli !== code.factorMilli ||
          before.label !== code.label ||
          before.ownPriceCents !== code.ownPriceCents)
      );
    });

    const nothingChanged =
      Object.keys(changes).length === 0 &&
      added.length === 0 &&
      removed.length === 0 &&
      changed.length === 0;
    if (nothingChanged) return current;

    const at = now.toISOString();
    db.prepare(
      'UPDATE products SET name = ?, search_name = ?, category_id = ?, price_cents = ?, ' +
        'ref_cost = ?, min_stock_milli = ?, tracks_expiry = ?, expiry_alert_days = ?, ' +
        'active = ?, updated_at = ? WHERE id = ?',
    ).run(
      next.name,
      searchKey(next.name),
      next.categoryId,
      next.priceCents,
      next.refCost,
      next.minStockMilli,
      next.tracksExpiry ? 1 : 0,
      next.expiryAlertDays,
      next.active ? 1 : 0,
      at,
      id,
    );
    const removeCode = db.prepare('DELETE FROM product_codes WHERE code = ? AND product_id = ?');
    for (const code of removed) removeCode.run(code.code, id);
    const updateCode = db.prepare(
      'UPDATE product_codes SET factor_milli = ?, label = ?, own_price_cents = ? WHERE code = ? AND product_id = ?',
    );
    for (const code of changed) {
      updateCode.run(code.factorMilli, code.label, code.ownPriceCents, code.code, id);
    }
    for (const code of added) insertCode(db, id, code, at);

    if (current.priceCents !== next.priceCents) {
      recordPrice(db, id, 'price', null, current.priceCents, next.priceCents, actor, at);
    }
    if (current.refCost !== next.refCost) {
      recordPrice(db, id, 'cost', null, current.refCost, next.refCost, actor, at);
      if (current.refCost === 0) giveCostToCounted(db, id, next.refCost, actor, at);
    }
    for (const code of [...added, ...changed]) {
      const before = previousCodes.get(code.code)?.ownPriceCents ?? null;
      if (before !== code.ownPriceCents) {
        recordPrice(db, id, 'pack_price', code.code, before, code.ownPriceCents, actor, at);
      }
    }
    for (const code of removed) {
      if (code.ownPriceCents !== null) {
        recordPrice(db, id, 'pack_price', code.code, code.ownPriceCents, null, actor, at);
      }
    }

    recordAudit(
      db,
      {
        actor,
        action: 'product_updated',
        entity: 'product',
        entityId: id,
        details: {
          name: next.name,
          ...(Object.keys(changes).length > 0 ? { changes } : {}),
          ...(added.length > 0 ? { codesAdded: added.map(codeSummary) } : {}),
          ...(removed.length > 0 ? { codesRemoved: removed.map(codeSummary) } : {}),
          ...(changed.length > 0
            ? {
                codesChanged: changed.map((code) => ({
                  from: codeSummary(previousCodes.get(code.code) ?? code),
                  to: codeSummary(code),
                })),
              }
            : {}),
          ...(warnings.length > 0 ? { acceptedWarnings: warnings } : {}),
        },
        ip,
      },
      now,
    );
    return requireProduct(db, id);
  });
}

// ---------------------------------------------------------------------------------------
// Histórico de preço

export interface PriceChange {
  id: number;
  field: PriceField;
  code: string | null;
  oldValue: number | null;
  newValue: number | null;
  actor: string;
  at: string;
}

/** Do mais novo para o mais antigo. */
export function listPriceHistory(db: Database, productId: number, limit = 100): PriceChange[] {
  requireProduct(db, productId);
  const rows = db
    .prepare(
      'SELECT id, field, code, old_value, new_value, actor, at FROM price_history ' +
        'WHERE product_id = ? ORDER BY id DESC LIMIT ?',
    )
    .all(productId, Math.min(Math.max(limit, 1), 500)) as unknown as {
    id: number;
    field: PriceField;
    code: string | null;
    old_value: number | null;
    new_value: number | null;
    actor: string;
    at: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    field: row.field,
    code: row.code,
    oldValue: row.old_value,
    newValue: row.new_value,
    actor: row.actor,
    at: row.at,
  }));
}

// ---------------------------------------------------------------------------------------
// Código interno sugerido

/**
 * Sugere um código interno livre a partir da primeira palavra do nome: "Pão Francês" →
 * "PAO"; se já existir, "PAO2", "PAO3"… A pessoa pode trocar.
 */
export function suggestInternalCode(db: Database, name: string): string {
  const firstWord = searchKey(name).split(' ')[0] ?? '';
  // Até 6 caracteres: nunca vira código de barras (8 a 14 dígitos).
  const base =
    firstWord
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6) || 'P';
  const taken = db.prepare('SELECT 1 FROM product_codes WHERE code = ?');
  if (taken.get(base) === undefined) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}${String(suffix)}`;
    if (taken.get(candidate) === undefined) return candidate;
  }
  throw new AppError('CODE_SUGGESTION_FAILED', 'Não achei um código livre: digite um.');
}
