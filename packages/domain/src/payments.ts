// Formas de pagamento da loja. Sem integração com maquininha nem Pix: o
// sistema só registra a forma e o valor.

export const PAYMENT_METHODS = ['cash', 'pix', 'debit', 'credit'] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Readonly<Record<PaymentMethod, string>> = {
  cash: 'Dinheiro',
  pix: 'Pix',
  debit: 'Débito',
  credit: 'Crédito',
};

/** Taxas em pontos-base: 1,5% = 150. Limite de 100% = 10000. */
export const MAX_FEE_BPS = 10_000;

/** 150 → "1,50%". */
export function formatBps(bps: number): string {
  return `${(bps / 100).toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

/** "1,5", "1,50%", ",5" ou "3," → 150, 150, 50, 300. Aceita até duas casas decimais. */
export function parseBps(text: string): number {
  const match = /^\s*(\d{0,3})(?:[.,](\d{0,2}))?\s*%?\s*$/.exec(text);
  const [whole, cents] = [match?.[1] ?? '', match?.[2] ?? ''];
  if (whole === '' && cents === '') throw new RangeError(`Taxa inválida: "${text}" (ex.: 1,5)`);
  const bps = Number(whole) * 100 + Number(cents.padEnd(2, '0'));
  if (bps > MAX_FEE_BPS) throw new RangeError('A taxa não pode passar de 100%');
  return bps;
}
