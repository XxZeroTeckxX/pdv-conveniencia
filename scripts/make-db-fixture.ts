// Banco de exemplo de uma versão, para o teste de migração: a cada
// release guarda-se um banco preenchido daquela versão; o teste migra cada um até a versão
// atual e confere as contagens de cada tabela.
//
//   node scripts/make-db-fixture.ts <versão> [migrações]
//   ex.: node scripts/make-db-fixture.ts 0.5.0      (todas as migrações de hoje)
//        node scripts/make-db-fixture.ts 0.3.1 1    (só até a 0001, como era na 0.3.1)
//
// Gera apps/server/test/fixtures/databases/v<versão>.sqlite e v<versão>.json (contagens).
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPin } from '../apps/server/src/auth/pin.ts';
import type { Database } from '../apps/server/src/db/connection.ts';
import { loadMigrations } from '../apps/server/src/db/migrations.ts';
import { openAppDatabase } from '../apps/server/src/db/open-app-database.ts';

export const FIXTURES_DIR = join(
  import.meta.dirname,
  '..',
  'apps',
  'server',
  'test',
  'fixtures',
  'databases',
);

const AT = '2026-12-20T21:00:00.000Z';

function tableExists(db: Database, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

function columnExists(db: Database, table: string, column: string): boolean {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((row) => row.name === column);
}

/** Dados de exemplo de tudo o que existe até o esquema do banco. Cresce a cada fase. */
async function fill(db: Database): Promise<void> {
  if (tableExists(db, 'users')) {
    const insertUser = db.prepare(
      'INSERT INTO users (name, role, pin_hash, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertUser.run('Administrador', 'admin', await hashPin('1111'), 1, AT, AT);
    insertUser.run('Dona da loja', 'owner', await hashPin('2222'), 1, AT, AT);
    insertUser.run('Ex-funcionário', 'owner', await hashPin('3333'), 0, AT, AT);
    db.prepare(
      'INSERT INTO auth_sessions (token_hash, user_id, created_at, last_seen_at, ip, user_agent) VALUES (?, 2, ?, ?, ?, ?)',
    ).run('a'.repeat(64), AT, AT, '192.168.10.20', 'caixa');
    const audit = db.prepare(
      'INSERT INTO audit_log (at, user_id, actor, action, entity, entity_id, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    audit.run(
      AT,
      1,
      'Administrador',
      'setup_admin_created',
      'user',
      '1',
      '{"name":"Administrador","role":"admin"}',
      '127.0.0.1',
    );
    audit.run(
      AT,
      1,
      'Administrador',
      'user_created',
      'user',
      '2',
      '{"name":"Dona da loja","role":"owner"}',
      '127.0.0.1',
    );
    audit.run(AT, 2, 'Dona da loja', 'login', null, null, null, '192.168.10.20');
    audit.run(
      AT,
      2,
      'Dona da loja',
      'settings_changed',
      'setting',
      'paymentFeesBps',
      '{"key":"paymentFeesBps"}',
      '192.168.10.20',
    );
    const setting = db.prepare(
      'INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)',
    );
    setting.run('paymentFeesBps', '{"cash":0,"pix":0,"debit":199,"credit":349}', AT, 2);
    setting.run('stockPolicy', '"block"', AT, 2);
  }
  if (tableExists(db, 'products')) {
    // Uma categoria nova, além da lista sugerida que a migração 0003 cria.
    db.prepare(
      'INSERT INTO categories (name, name_key, active, created_at, updated_at) VALUES (?, ?, 0, ?, ?)',
    ).run('Sorvetes', 'sorvetes', AT, AT);
    const product = db.prepare(
      'INSERT INTO products (name, search_name, category_id, price_cents, ref_cost, min_stock_milli, ' +
        'tracks_expiry, expiry_alert_days, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    product.run(
      'Refrigerante Lata 350ml',
      'refrigerante lata 350ml',
      3,
      600,
      35_000,
      24_000,
      0,
      null,
      1,
      AT,
      AT,
    );
    product.run('Pão Francês', 'pao frances', 7, 75, 4000, 0, 1, 1, 1, AT, AT);
    product.run(
      'Picolé (fora de linha)',
      'picole (fora de linha)',
      12,
      400,
      20_000,
      0,
      1,
      null,
      0,
      AT,
      AT,
    );
    const code = db.prepare(
      'INSERT INTO product_codes (product_id, code, kind, factor_milli, label, own_price_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    code.run(1, '2000000000015', 'barcode', 1000, null, null, AT);
    code.run(1, '2000000000022', 'barcode', 12_000, 'Fardo 12', 6500, AT);
    code.run(2, 'PAO', 'internal', 1000, null, null, AT);
    code.run(3, '2000000000039', 'barcode', 1000, null, null, AT);
    const price = db.prepare(
      'INSERT INTO price_history (product_id, field, code, old_value, new_value, user_id, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    price.run(1, 'price', null, null, 550, 2, 'Dona da loja', AT);
    price.run(1, 'price', null, 550, 600, 2, 'Dona da loja', AT);
    price.run(1, 'pack_price', '2000000000022', null, 6500, 2, 'Dona da loja', AT);
    db.prepare(
      'INSERT INTO audit_log (at, user_id, actor, action, entity, entity_id, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      AT,
      2,
      'Dona da loja',
      'product_created',
      'product',
      '1',
      '{"name":"Refrigerante Lata 350ml"}',
      '192.168.10.20',
    );
  }
  if (tableExists(db, 'stock_movements')) {
    // Uma entrada (fardo do refrigerante e pão), uma desfeita, um ajuste, uma contagem que
    // gerou lote, uma venda sem estoque (negativo) e a regularização dela.
    const entry = db.prepare(
      'INSERT INTO stock_entries (note, user_id, actor, at, reversed_at, reversed_by) VALUES (?, ?, ?, ?, ?, ?)',
    );
    entry.run('Distribuidora', 2, 'Dona da loja', AT, null, null);
    entry.run(null, 2, 'Dona da loja', AT, AT, 'Dona da loja');
    entry.run(null, 2, 'Dona da loja', AT, null, null);
    const lot = db.prepare(
      'INSERT INTO stock_lots (product_id, entry_id, adjustment_id, pack_code, pack_factor_milli, packs, ' +
        'expiry_date, initial_qty_milli, total_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const adjustment = db.prepare(
      'INSERT INTO stock_adjustments (product_id, reason, note, counted_qty_milli, previous_qty_milli, user_id, actor, at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const move = db.prepare(
      'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, entry_id, adjustment_id, user_id, actor, at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    lot.run(1, 1, null, '2000000000022', 12_000, 2, null, 24_000, 5000, AT);
    lot.run(2, 1, null, 'PAO', 1000, 30, '2026-12-21', 30_000, 1200, AT);
    lot.run(2, 2, null, null, 1000, 5, '2026-12-22', 5000, 250, AT);
    move.run(1, 1, 'entry', 24_000, 5000, 1, null, 2, 'Dona da loja', AT);
    move.run(2, 2, 'entry', 30_000, 1200, 1, null, 2, 'Dona da loja', AT);
    move.run(2, 3, 'entry', 5000, 250, 2, null, 2, 'Dona da loja', AT);
    move.run(2, 3, 'entry_reversal', -5000, -250, 2, null, 2, 'Dona da loja', AT);
    adjustment.run(1, 'breakage', 'caiu', null, 24_000, 2, 'Dona da loja', AT);
    move.run(1, 1, 'adjustment', -2000, -417, null, 1, 2, 'Dona da loja', AT);
    adjustment.run(2, 'inventory', null, 32_000, 30_000, 2, 'Dona da loja', AT);
    lot.run(2, null, 2, null, null, null, '2026-12-21', 2000, 80, AT);
    move.run(2, 4, 'adjustment', 2000, 80, null, 2, 2, 'Dona da loja', AT);
    // Gelo vendido sem estoque e regularizado pela terceira entrada.
    move.run(3, null, 'sale', -2000, -800, null, null, 2, 'Dona da loja', AT);
    lot.run(3, 3, null, null, 1000, 10, '2027-01-31', 10_000, 4000, AT);
    move.run(3, 5, 'entry', 10_000, 4000, 3, null, 2, 'Dona da loja', AT);
    move.run(3, 5, 'settlement', -2000, -800, 3, null, 2, 'Dona da loja', AT);
    move.run(3, null, 'settlement', 2000, 800, 3, null, 2, 'Dona da loja', AT);
    db.prepare(
      'INSERT INTO price_history (product_id, field, code, old_value, new_value, user_id, actor, at, entry_id) ' +
        "VALUES (1, 'cost', NULL, 35000, 20833, 2, 'Dona da loja', ?, 1)",
    ).run(AT);
    const audit = db.prepare(
      'INSERT INTO audit_log (at, user_id, actor, action, entity, entity_id, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    audit.run(
      AT,
      2,
      'Dona da loja',
      'stock_entry_created',
      'stock_entry',
      '1',
      '{}',
      '192.168.10.20',
    );
    audit.run(
      AT,
      2,
      'Dona da loja',
      'stock_adjusted',
      'product',
      '1',
      '{"reason":"breakage"}',
      '192.168.10.20',
    );
  }
  if (tableExists(db, 'cash_sessions')) {
    // Um caixa fechado (reaberto uma vez), com sangria, suprimento e um lançamento
    // desfeito, e o caixa do dia seguinte ainda aberto.
    const open = db.prepare(
      'INSERT INTO cash_sessions (business_date, status, opened_at, opened_by_user_id, opened_by, ' +
        "opening_float_cents, suggested_float_cents) VALUES (?, 'open', ?, 2, 'Dona da loja', ?, ?)",
    );
    const movement = db.prepare(
      'INSERT INTO cash_movements (cash_session_id, type, amount_cents, reason, user_id, actor, at) ' +
        "VALUES (?, ?, ?, ?, 2, 'Dona da loja', ?)",
    );
    const close = db.prepare(
      "UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by_user_id = 2, " +
        "closed_by = 'Dona da loja', cash_count = ?, counted_cash_cents = ?, " +
        'expected_cash_cents = ?, left_in_drawer_cents = ?, pix_total_cents = 0, ' +
        'debit_total_cents = 0, credit_total_cents = 0, pix_checked_cents = ?, ' +
        'debit_checked_cents = NULL, credit_checked_cents = ?, note = ? WHERE id = ?',
    );
    const count =
      '{"notes":{"20000":0,"10000":1,"5000":0,"2000":2,"1000":0,"500":0,"200":0},"coinsCents":450}';
    open.run('2026-12-18', AT, 10000, null);
    movement.run(1, 'supply', 5000, 'Mais troco', AT);
    movement.run(1, 'withdrawal', 5000, 'Depósito no banco', AT);
    movement.run(1, 'withdrawal', 9900, 'Digitado errado', AT);
    db.prepare(
      "UPDATE cash_movements SET reversed_at = ?, reversed_by = 'Dona da loja' WHERE id = 3",
    ).run(AT);
    close.run(AT, count, 14450, 10000, 10000, 0, null, 'Sobra no troco', 1);
    db.prepare(
      "UPDATE cash_sessions SET status = 'open', reopen_count = 1, closed_at = NULL, " +
        'closed_by_user_id = NULL, closed_by = NULL, cash_count = NULL, counted_cash_cents = NULL, ' +
        'expected_cash_cents = NULL, left_in_drawer_cents = NULL, pix_total_cents = NULL, ' +
        'debit_total_cents = NULL, credit_total_cents = NULL, pix_checked_cents = NULL, ' +
        'debit_checked_cents = NULL, credit_checked_cents = NULL, note = NULL WHERE id = 1',
    ).run();
    movement.run(1, 'withdrawal', 4450, 'Retirado no fechamento (caixa reaberto)', AT);
    // Na gaveta ficaram os R$ 100,00; a sobra do primeiro fechamento continua aparecendo.
    const recount =
      '{"notes":{"20000":0,"10000":1,"5000":0,"2000":0,"1000":0,"500":0,"200":0},"coinsCents":0}';
    close.run(AT, recount, 10000, 5550, 10000, 0, 1250, 'Sobra no troco', 1);
    open.run('2026-12-19', AT, 10000, 10000);
    movement.run(2, 'supply', 2000, 'Mais troco', AT);
    const audit = db.prepare(
      'INSERT INTO audit_log (at, user_id, actor, action, entity, entity_id, details, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const action of ['cash_opened', 'cash_closed', 'cash_reopened', 'cash_closed']) {
      audit.run(AT, 2, 'Dona da loja', action, 'cash_session', '1', '{}', '192.168.10.20');
    }
  }
  if (tableExists(db, 'sales')) {
    // Uma venda no caixa aberto: uma lata e um fardo do refrigerante (lote 1, que tinha
    // 22 un e R$ 45,83 depois da quebra), Pix e dinheiro com troco.
    db.prepare(
      'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, gross_cents, ' +
        "total_cents, cost_cents, change_cents, user_id, actor, at) VALUES ('exemplo-venda-0001', ?, 2, " +
        "'2026-12-19', 7100, 7100, 2708, 500, 2, 'Dona da loja', ?)",
    ).run('a'.repeat(64), AT);
    const item = db.prepare(
      'INSERT INTO sale_items (sale_id, line_no, product_id, code, factor_milli, packs, qty_milli, ' +
        'description, unit_price_cents, gross_cents, net_cents, cost_cents) VALUES (1, ?, 1, ?, ?, 1, ?, ?, ?, ?, ?, ?)',
    );
    item.run(1, '2000000000015', 1000, 1000, 'Refrigerante Lata 350ml', 600, 600, 600, 208);
    item.run(
      2,
      '2000000000022',
      12_000,
      12_000,
      'Refrigerante Lata 350ml (Fardo 12)',
      6500,
      6500,
      6500,
      2500,
    );
    const move = db.prepare(
      "INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, sale_item_id, user_id, actor, at) VALUES (1, 1, 'sale', ?, ?, ?, 2, 'Dona da loja', ?)",
    );
    move.run(-1000, -208, 1, AT);
    move.run(-12_000, -2500, 2, AT);
    const payment = db.prepare(
      'INSERT INTO sale_payments (sale_id, method, amount_cents, tendered_cents, change_cents, fee_bps, fee_cents) VALUES (1, ?, ?, ?, ?, ?, ?)',
    );
    payment.run('pix', 1000, 1000, 0, 0, 0);
    payment.run('cash', 6100, 6600, 500, 0, 0);
  }
  if (tableExists(db, 'returns')) {
    // A venda 1 tem uma devolução de 6 latas do fardo (voltaram ao lote) e depois o
    // cancelamento do resto, com reembolso no Pix e em dinheiro.
    const back = db.prepare(
      'INSERT INTO returns (sale_id, kind, reason, note, restock, cash_session_id, refund_cents, user_id, actor, at) ' +
        "VALUES (1, ?, ?, ?, 1, 2, ?, 2, 'Dona da loja', ?)",
    );
    const item = db.prepare(
      'INSERT INTO return_items (return_id, sale_item_id, qty_milli, restocked_qty_milli, refund_cents, cost_cents, restocked_cost_cents) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const move = db.prepare(
      'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, return_item_id, user_id, actor, at) ' +
        "VALUES (1, 1, ?, ?, ?, ?, 2, 'Dona da loja', ?)",
    );
    const refund = db.prepare(
      'INSERT INTO return_refunds (return_id, method, amount_cents) VALUES (?, ?, ?)',
    );
    back.run('return', 'customer_gave_up', null, 3250, AT);
    item.run(1, 2, 6000, 6000, 3250, 1250, 1250);
    move.run('return', 6000, 1250, 1, AT);
    refund.run(1, 'cash', 3250);
    back.run('cancellation', 'other', 'Cliente desistiu do resto', 3850, AT);
    item.run(2, 1, 1000, 1000, 600, 208, 208);
    item.run(2, 2, 6000, 6000, 3250, 1250, 1250);
    move.run('sale_reversal', 1000, 208, 2, AT);
    move.run('sale_reversal', 6000, 1250, 3, AT);
    refund.run(2, 'pix', 1000);
    refund.run(2, 'cash', 2850);
    db.prepare(
      "UPDATE sales SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'Dona da loja', cancellation_id = 2 WHERE id = 1",
    ).run(AT);
    db.prepare(
      'INSERT INTO audit_log (at, user_id, actor, action, entity, entity_id, details, ip) VALUES (?, 2, ?, ?, ?, ?, ?, ?)',
    ).run(AT, 'Dona da loja', 'sale_cancelled', 'sale', '1', '{}', '192.168.10.20');
  }
  if (tableExists(db, 'promotions')) {
    // Um combo ativo (refrigerante + 2 pães por R$ 7,00) e um desativado, e uma venda com o
    // combo aplicado: R$ 0,50 de desconto rateado pelo preço cheio (R$ 0,40 e R$ 0,10).
    const promotion = db.prepare(
      "INSERT INTO promotions (type, name, name_key, active, params, created_at, updated_at) VALUES ('combo', ?, ?, ?, ?, ?, ?)",
    );
    const group = db.prepare(
      'INSERT INTO promotion_groups (promotion_id, position, qty_milli) VALUES (?, ?, ?)',
    );
    const groupProduct = db.prepare(
      'INSERT INTO promotion_group_products (group_id, product_id) VALUES (?, ?)',
    );
    promotion.run('Refri + 2 pães', 'refri + 2 paes', 1, '{"priceCents":700}', AT, AT);
    group.run(1, 1, 1000);
    groupProduct.run(1, 1);
    group.run(1, 2, 2000);
    groupProduct.run(2, 2);
    promotion.run('Dois picolés', 'dois picoles', 0, '{"priceCents":700}', AT, AT);
    group.run(2, 1, 2000);
    groupProduct.run(3, 3);
    db.prepare(
      'INSERT INTO sales (client_id, request_hash, cash_session_id, business_date, gross_cents, ' +
        "discount_cents, total_cents, cost_cents, change_cents, user_id, actor, at) VALUES ('exemplo-venda-0002', ?, 2, " +
        "'2026-12-19', 750, 50, 700, 288, 300, 2, 'Dona da loja', ?)",
    ).run('b'.repeat(64), AT);
    const item = db.prepare(
      'INSERT INTO sale_items (sale_id, line_no, product_id, code, factor_milli, packs, qty_milli, ' +
        'description, unit_price_cents, gross_cents, discount_cents, net_cents, cost_cents) VALUES (2, ?, ?, ?, 1000, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    item.run(1, 1, '2000000000015', 1, 1000, 'Refrigerante Lata 350ml', 600, 600, 40, 560, 208);
    item.run(2, 2, 'PAO', 2, 2000, 'Pão Francês', 75, 150, 10, 140, 80);
    const move = db.prepare(
      "INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, sale_item_id, user_id, actor, at) VALUES (?, ?, 'sale', ?, ?, ?, 2, 'Dona da loja', ?)",
    );
    move.run(1, 1, -1000, -208, 3, AT);
    move.run(2, 2, -2000, -80, 4, AT);
    db.prepare(
      "INSERT INTO sale_payments (sale_id, method, amount_cents, tendered_cents, change_cents, fee_bps, fee_cents) VALUES (2, 'cash', 700, 1000, 300, 0, 0)",
    ).run();
    db.prepare(
      "INSERT INTO sale_promotions (sale_id, promotion_id, name, times, discount_cents) VALUES (2, 1, 'Refri + 2 pães', 1, 50)",
    ).run();
    const applied = db.prepare(
      'INSERT INTO sale_promotion_items (sale_promotion_id, sale_item_id, qty_milli, discount_cents) VALUES (1, ?, ?, ?)',
    );
    applied.run(3, 1000, 40);
    applied.run(4, 2000, 10);
    const audit = db.prepare(
      'INSERT INTO audit_log (at, user_id, actor, action, entity, entity_id, details, ip) VALUES (?, 2, ?, ?, ?, ?, ?, ?)',
    );
    audit.run(AT, 'Dona da loja', 'promotion_created', 'promotion', '1', '{}', '192.168.10.20');
    audit.run(AT, 'Dona da loja', 'promotion_created', 'promotion', '2', '{}', '192.168.10.20');
  }
  if (columnExists(db, 'cash_movements', 'client_id')) {
    // Desde a 0009: uma sangria e uma quebra lançadas com o identificador do pedido.
    db.prepare(
      'INSERT INTO cash_movements (cash_session_id, type, amount_cents, reason, user_id, actor, at, ' +
        "client_id, request_hash) VALUES (2, 'withdrawal', 1000, 'Cofre', 2, 'Dona da loja', ?, ?, ?)",
    ).run(AT, 'fixture-sangria-0001', 'b'.repeat(64));
    const adjustmentId = Number(
      db
        .prepare(
          'INSERT INTO stock_adjustments (product_id, reason, note, counted_qty_milli, previous_qty_milli, ' +
            "user_id, actor, at, client_id, request_hash) VALUES (1, 'breakage', NULL, NULL, 22000, 2, " +
            "'Dona da loja', ?, ?, ?)",
        )
        .run(AT, 'fixture-quebra-0001', 'c'.repeat(64)).lastInsertRowid,
    );
    db.prepare(
      'INSERT INTO stock_movements (product_id, lot_id, type, qty_milli, cost_cents, adjustment_id, user_id, actor, at) ' +
        "VALUES (1, 1, 'adjustment', -1000, -208, ?, 2, 'Dona da loja', ?)",
    ).run(adjustmentId, AT);
  }
}

function counts(db: Database): Record<string, number> {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      Number(db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get()?.n),
    ]),
  );
}

export async function makeFixture(version: string, migrationCount?: number): Promise<string> {
  const all = loadMigrations();
  const upTo = migrationCount ?? all.length;
  const work = mkdtempSync(join(tmpdir(), 'pdv-fixture-'));
  try {
    const migrationsDir = join(work, 'migracoes');
    mkdirSync(migrationsDir);
    for (const m of all.slice(0, upTo)) {
      writeFileSync(
        join(migrationsDir, `${String(m.version).padStart(4, '0')}_${m.name}.sql`),
        m.sql,
      );
    }
    const dataDir = join(work, 'dados');
    const config = {
      environment: 'test' as const,
      host: '127.0.0.1',
      port: 0,
      dataDir,
      allowSeed: false,
    };
    const { db } = openAppDatabase(config, version, migrationsDir);
    await fill(db);
    // Um arquivo só, sem -wal: volta ao modo de diário comum antes de fechar.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('PRAGMA journal_mode = DELETE');
    const expected = { appVersion: version, schemaVersion: upTo, counts: counts(db) };
    db.close();
    mkdirSync(FIXTURES_DIR, { recursive: true });
    const target = join(FIXTURES_DIR, `v${version}.sqlite`);
    copyFileSync(join(dataDir, 'db', 'pdv.sqlite'), target);
    writeFileSync(join(FIXTURES_DIR, `v${version}.json`), `${JSON.stringify(expected, null, 2)}\n`);
    return target;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [version, count] = process.argv.slice(2);
  if (version === undefined || !/^\d+\.\d+\.\d+$/.test(version)) {
    console.error('Uso: node scripts/make-db-fixture.ts <versão> [migrações]');
    process.exit(2);
  }
  const target = await makeFixture(version, count === undefined ? undefined : Number(count));
  console.log(`Banco de exemplo: ${target}`);
}
