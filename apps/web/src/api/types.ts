// Formatos das respostas da API. Espelham as rotas do servidor.
import type {
  AdjustmentReason,
  CodeKind,
  MovementType,
  PaymentMethod,
  ProfitTotals,
  ReturnKind,
  ReturnReason,
  SettingKey,
  Settings,
  UserRole,
} from '@pdv/domain';

export interface SessionUser {
  id: number;
  name: string;
  role: UserRole;
}

export interface ExportReminder {
  due: boolean;
  lastExportAt: string | null;
  days: number;
}

export interface SessionInfo {
  user: SessionUser | null;
  setup: { needed: boolean; allowedHere: boolean };
  /** Exatamente um usuário ativo: sem troca de usuário e direto ao PIN. */
  singleUser: boolean;
  admin?: { exportReminder?: ExportReminder | null; clockWarning?: string | null };
}

export interface LoginUser {
  id: number;
  name: string;
}

export interface UserSummary {
  id: number;
  name: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BackupKind = 'auto' | 'manual' | 'safety' | 'pre-update';

export interface BackupItem {
  kind: BackupKind;
  fileName: string;
  sizeBytes: number;
  createdAt: string | null;
  appVersion: string | null;
  schemaVersion: number | null;
  problem: string | null;
}

export interface BackupsResponse {
  backups: BackupItem[];
  status: {
    busy: boolean;
    lastAutomaticError: string | null;
    /** `null` = o histórico das cópias não pôde ser lido agora. */
    exportReminder: ExportReminder | null;
    /** Relógio do PC fora de hora. */
    clockWarning: string | null;
  };
}

export interface RestoreResponse {
  restoredCreatedAt: string;
  safetyBackup: string | null;
}

export interface SettingsResponse {
  settings: Settings;
  editable: SettingKey[];
}

export interface AuditEntry {
  id: number;
  at: string;
  userId: number | null;
  actor: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
}

export interface AuditResponse {
  entries: AuditEntry[];
  nextBeforeId: number | null;
}

// Produtos

export interface Category {
  id: number;
  name: string;
  active: boolean;
  /** Só os que estão em linha: os que a lista da categoria mostra. */
  productCount: number;
}

export interface ProductCode {
  code: string;
  kind: CodeKind;
  factorMilli: number;
  label: string | null;
  ownPriceCents: number | null;
  /** O preço que vale: o próprio da embalagem ou fator × preço da unidade. */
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
  /** Custo de referência em centésimos de centavo (4 casas). */
  refCost: number;
  minStockMilli: number;
  tracksExpiry: boolean;
  expiryAlertDays: number | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  codes: ProductCode[];
}

export interface ProductListItem {
  id: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  priceCents: number;
  refCost: number;
  marginBps: number | null;
  active: boolean;
  codes: { code: string; kind: CodeKind; factorMilli: number }[];
}

export interface ProductPage {
  products: ProductListItem[];
  total: number;
}

export interface CodeInputBody {
  code: string;
  factorMilli: number;
  label: string | null;
  ownPriceCents: number | null;
}

/** O produto inteiro, como o formulário envia para criar ou salvar. */
export interface ProductInputBody {
  name: string;
  categoryId: number | null;
  priceCents: number;
  refCost: number;
  minStockMilli: number;
  tracksExpiry: boolean;
  expiryAlertDays: number | null;
  active: boolean;
  codes: CodeInputBody[];
  confirmedCodes?: string[];
  /** Produto novo: o mesmo em toda tentativa de salvar. */
  clientId?: string;
  /** Produto existente: o `updatedAt` que a tela abriu. */
  openedAt?: string;
}

export type PriceField = 'price' | 'cost' | 'pack_price';

export interface PriceChange {
  id: number;
  field: PriceField;
  code: string | null;
  oldValue: number | null;
  newValue: number | null;
  actor: string;
  at: string;
}

/** O aviso de código de barras fora do padrão que volta no erro 409. */
export interface CodeWarning {
  code: string;
  warning: string;
}

// Estoque

export type StockAlert = 'expired' | 'expiring' | 'below_min' | 'negative';

export interface StockItem {
  productId: number;
  name: string;
  categoryName: string | null;
  priceCents: number;
  /** Custo em centésimos de centavo; zero é custo ainda não informado. */
  refCost: number;
  marginBps: number | null;
  active: boolean;
  tracksExpiry: boolean;
  minStockMilli: number;
  balanceMilli: number;
  pendingMilli: number;
  expiredMilli: number;
  expiringMilli: number;
  nextExpiry: string | null;
  alerts: StockAlert[];
}

export interface StockPage {
  items: StockItem[];
  total: number;
}

export type AlertCounts = Record<StockAlert, number>;

export interface LotView {
  lotId: number;
  expiryDate: string | null;
  status: 'expired' | 'expiring' | 'ok' | null;
  initialQtyMilli: number;
  qtyMilli: number;
  costCents: number;
  createdAt: string;
  entryId: number | null;
  adjustmentId: number | null;
  packCode: string | null;
}

export interface ProductStock {
  productId: number;
  balanceMilli: number;
  pendingMilli: number;
  pendingCostCents: number;
  minStockMilli: number;
  alertDays: number;
  lots: LotView[];
}

export interface MovementView {
  id: number;
  type: MovementType;
  lotId: number | null;
  expiryDate: string | null;
  qtyMilli: number;
  costCents: number;
  entryId: number | null;
  adjustmentId: number | null;
  reason: AdjustmentReason | null;
  note: string | null;
  actor: string;
  at: string;
}

export interface EntryLine {
  lotId: number;
  productId: number;
  productName: string;
  packCode: string | null;
  packFactorMilli: number;
  packs: number;
  qtyMilli: number;
  totalCostCents: number;
  expiryDate: string | null;
  /** Quantas já tinham sido vendidas sem estoque quando a entrada chegou. */
  settledMilli: number;
}

export interface Entry {
  id: number;
  note: string | null;
  actor: string;
  at: string;
  reversedAt: string | null;
  reversedBy: string | null;
  canUndo: boolean;
  totalCostCents: number;
  lines: EntryLine[];
}

export interface EntrySummary {
  id: number;
  note: string | null;
  actor: string;
  at: string;
  reversedAt: string | null;
  lineCount: number;
  totalCostCents: number;
}

export interface AdjustmentResult {
  adjustmentId: number;
  productId: number;
  reason: AdjustmentReason;
  changeMilli: number;
  balanceMilli: number;
  /** A contagem do estoque que a loja já tinha: nem lucro nem perda. */
  opening: boolean;
}

// Caixa

export interface CashCount {
  notes: Record<string, number>;
  coinsCents: number;
}

export type CheckedMethod = 'pix' | 'debit' | 'credit';

export interface CashClosing {
  closedAt: string;
  closedBy: string;
  count: CashCount;
  countedCashCents: number;
  expectedCashCents: number;
  differenceCents: number;
  leftInDrawerCents: number;
  takenOutCents: number;
  totals: Record<CheckedMethod, number>;
  checked: Record<CheckedMethod, number | null>;
  note: string | null;
}

export interface CashSession {
  id: number;
  businessDate: string;
  status: 'open' | 'closed';
  openedAt: string;
  openedBy: string;
  openingFloatCents: number;
  suggestedFloatCents: number | null;
  reopenCount: number;
  /** Hora do aviso de caixa aberto. */
  deadline: string;
  /** Até quando dá para reabrir, depois de fechado. */
  reopenUntil: string;
  closing: CashClosing | null;
}

export interface CashMovement {
  id: number;
  type: 'withdrawal' | 'supply';
  amountCents: number;
  reason: string;
  actor: string;
  at: string;
  reversedAt: string | null;
  reversedBy: string | null;
}

export interface CashSummary {
  openingFloatCents: number;
  cashReceivedCents: number;
  changeCents: number;
  cashRefundsCents: number;
  withdrawalsCents: number;
  suppliesCents: number;
  expectedCashCents: number;
  salesByMethod: Record<'cash' | CheckedMethod, number>;
  salesCount: number;
  salesTotalCents: number;
  refundsByMethod: Record<'cash' | CheckedMethod, number>;
  refundsTotalCents: number;
  /** Vendas menos reembolsos, por forma: o que se confere com a maquininha. */
  netByMethod: Record<'cash' | CheckedMethod, number>;
}

/** Devolução feita neste caixa, de uma venda de outro dia. */
export interface OtherDayReturn {
  id: number;
  saleId: number;
  saleBusinessDate: string;
  kind: ReturnKind;
  at: string;
  actor: string;
  refundCents: number;
  refunds: { method: PaymentMethod; amountCents: number }[];
}

export interface CashReport {
  session: CashSession;
  summary: CashSummary;
  movements: CashMovement[];
  otherDayReturns: OtherDayReturn[];
  overdue: boolean;
  canReopen: boolean;
}

export interface CashCurrent {
  open: CashReport | null;
  opening: {
    businessDate: string;
    suggestedFloatCents: number | null;
    blocked: string | null;
  } | null;
  reopenable: CashSession | null;
  /** O caixa do dia que as telas chamam de hoje, se já houve um. */
  todayId: number | null;
}

export interface CashStatus {
  open: {
    id: number;
    businessDate: string;
    openedAt: string;
    openedBy: string;
    deadline: string;
    overdue: boolean;
  } | null;
  /** O dia de hoje para a loja: de madrugada, ainda a noite do caixa. */
  today: string;
  /** Fechado, e vender mais é reabrir (não abrir o do dia seguinte). */
  canReopen: boolean;
}

// Venda

export type StockWarning = 'no_stock' | 'expired_only';

export interface CheckedLine {
  index: number;
  productId: number;
  description: string;
  unitPriceCents: number;
  priceChanged: boolean;
  shortfallMilli: number;
  warning: StockWarning | null;
  /** Desconto dos combos nesta linha. */
  discountCents: number;
}

/** Combo que a venda aplicou, com o nome como estava. */
export interface AppliedPromotion {
  promotionId: number;
  name: string;
  times: number;
  discountCents: number;
}

export interface SaleCheck {
  lines: CheckedLine[];
  grossCents: number;
  discountCents: number;
  totalCents: number;
  promotions: AppliedPromotion[];
  stockPolicy: 'allow-with-warning' | 'block';
  blocked: boolean;
  cashOpen: boolean;
}

export interface SaleItem {
  lineNo: number;
  productId: number;
  code: string | null;
  factorMilli: number;
  packs: number;
  qtyMilli: number;
  description: string;
  unitPriceCents: number;
  grossCents: number;
  discountCents: number;
  netCents: number;
  costCents: number;
  returnedQtyMilli: number;
  refundedCents: number;
  returnedCostCents: number;
}

export interface SalePayment {
  method: PaymentMethod;
  amountCents: number;
  tenderedCents: number;
  changeCents: number;
  feeBps: number;
  feeCents: number;
}

export interface Sale {
  id: number;
  clientId: string;
  cashSessionId: number;
  businessDate: string;
  status: 'completed' | 'cancelled';
  at: string;
  actor: string;
  grossCents: number;
  discountCents: number;
  totalCents: number;
  costCents: number;
  changeCents: number;
  items: SaleItem[];
  payments: SalePayment[];
  promotions: AppliedPromotion[];
  cancelledAt: string | null;
  cancelledBy: string | null;
  refundedCents: number;
  returns: SaleReturn[];
}

export interface SaleReturn {
  id: number;
  /** O pedido que a gravou: diz se a tentativa sem resposta entrou. */
  clientId: string | null;
  kind: ReturnKind;
  reason: ReturnReason;
  note: string | null;
  restock: boolean;
  cashSessionId: number;
  /** Data do caixa em que foi feita. */
  businessDate: string;
  refundCents: number;
  actor: string;
  at: string;
  refunds: { method: PaymentMethod; amountCents: number }[];
  items: { lineNo: number; qtyMilli: number; restockedQtyMilli: number; refundCents: number }[];
}

export interface SaleSummary {
  id: number;
  businessDate: string;
  at: string;
  actor: string;
  status: 'completed' | 'cancelled';
  totalCents: number;
  refundedCents: number;
  itemCount: number;
  methods: PaymentMethod[];
}

export interface FinalizeResult {
  sale: Sale;
  warnings: { lineNo: number; description: string; warning: StockWarning }[];
  replayed: boolean;
}

/** Combo como a tela de cadastro mostra. */
export interface PromotionView {
  id: number;
  type: 'combo';
  name: string;
  active: boolean;
  priceCents: number;
  groups: {
    qtyMilli: number;
    products: { id: number; name: string; priceCents: number; active: boolean }[];
  }[];
  /** Quanto sairia sem desconto pelos preços de hoje (do item mais barato ao mais caro). */
  normalRange: { minCents: number; maxCents: number } | null;
  createdAt: string;
  updatedAt: string;
}

export interface ComboBody {
  name: string;
  priceCents: number;
  active: boolean;
  groups: { qtyMilli: number; productIds: number[] }[];
  /** Combo novo: o mesmo em toda tentativa de salvar. */
  clientId?: string;
  /** Combo existente: o `updatedAt` que a tela abriu. */
  openedAt?: string;
}

// Relatórios

export interface ReportPeriodBody {
  from: string;
  to: string;
}

export interface ProductProfit {
  productId: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  soldQtyMilli: number;
  returnedQtyMilli: number;
  salesCents: number;
  refundsCents: number;
  revenueCents: number;
  costCents: number;
  profitCents: number;
  marginBps: number | null;
  lossCents: number;
}

export interface ProfitReport {
  period: ReportPeriodBody;
  totals: ProfitTotals;
  /** Vendido com custo zero; `stillMissing`: algum destes produtos continua sem custo. */
  withoutCost: { revenueCents: number; stillMissing: boolean };
  cancellationsCount: number;
  returnsCount: number;
  byProduct: ProductProfit[];
  byCategory: {
    categoryId: number | null;
    name: string | null;
    revenueCents: number;
    costCents: number;
    profitCents: number;
    marginBps: number | null;
    lossCents: number;
  }[];
  byMethod: {
    method: PaymentMethod;
    salesCents: number;
    refundsCents: number;
    revenueCents: number;
    costCents: number;
    feesCents: number;
    profitCents: number;
  }[];
  byPromotion: { promotionId: number; name: string; times: number; discountCents: number }[];
}

export interface SalesPeriodRow {
  key: string;
  salesCount: number;
  grossCents: number;
  discountCents: number;
  salesCents: number;
  refundsCents: number;
  revenueCents: number;
  costCents: number;
  profitCents: number;
  marginBps: number | null;
  feesCents: number;
  profitAfterFeesCents: number;
  averageTicketCents: number | null;
}

export interface SalesPeriodReport {
  period: ReportPeriodBody;
  grouping: 'day' | 'month';
  rows: SalesPeriodRow[];
  totals: SalesPeriodRow;
}

export interface StockValueReport {
  /** Quando a conta foi feita. */
  at: string;
  totals: { productsCount: number; costCents: number; saleValueCents: number };
  byCategory: {
    categoryId: number | null;
    name: string | null;
    productsCount: number;
    costCents: number;
    saleValueCents: number;
  }[];
  products: {
    productId: number;
    name: string;
    categoryId: number | null;
    categoryName: string | null;
    active: boolean;
    qtyMilli: number;
    costCents: number;
    saleValueCents: number;
  }[];
}

export interface ExpiryReport {
  today: string;
  days: number;
  totals: { lots: number; expiredCostCents: number; expiringCostCents: number };
  lots: {
    lotId: number;
    productId: number;
    productName: string;
    expiryDate: string;
    status: 'expired' | 'expiring';
    qtyMilli: number;
    costCents: number;
  }[];
}

export interface MarginRow {
  productId: number;
  name: string;
  categoryName: string | null;
  priceCents: number;
  refCost: number;
  marginBps: number | null;
  costMissing: boolean;
}

export interface ClosingRow {
  sessionId: number;
  businessDate: string;
  status: 'open' | 'closed';
  openedBy: string;
  closedBy: string | null;
  salesCount: number;
  salesTotalCents: number;
  refundsTotalCents: number;
  withdrawalsCents: number;
  suppliesCents: number;
  expectedCashCents: number;
  countedCashCents: number | null;
  differenceCents: number | null;
  methods: Record<'pix' | 'debit' | 'credit', { systemCents: number; checkedCents: number | null }>;
}

export interface ClosingsReport {
  period: ReportPeriodBody;
  rows: ClosingRow[];
  totals: {
    sessions: number;
    salesTotalCents: number;
    refundsTotalCents: number;
    withdrawalsCents: number;
    suppliesCents: number;
    overCents: number;
    shortCents: number;
    differenceCents: number;
  };
}

/** Instalador do app do caixa que está no servidor (GET /api/cashier-app). */
export interface CashierAppInfo {
  versao: string;
  tamanho: number;
  /** Endereço do servidor na rede da loja; `null` se a release não o gravou. */
  endereco: string | null;
}
