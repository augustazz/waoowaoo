export const BILLING_CURRENCY = 'CNY' as const
export type BillingCurrency = typeof BILLING_CURRENCY

/** Commercial ledger amounts are integer CNY fen, never binary floating money. */
export function assertMinorAmount(value: number, field = 'amountFen'): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) throw new RangeError(`${field} must be integer fen within the database range`)
  return value
}

export function parseCnyToFen(value: string): number {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) throw new RangeError('amount must be CNY with at most two decimal places')
  const [whole, fraction = ''] = value.split('.')
  return assertMinorAmount(Number(whole) * 100 + Number(fraction.padEnd(2, '0')))
}

export function formatCny(amountFen: number): string {
  if (!Number.isSafeInteger(amountFen)) throw new RangeError('amount must be integer fen')
  const absolute = Math.abs(amountFen)
  const whole = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${amountFen < 0 ? '-' : ''}¥${whole}.${String(absolute % 100).padStart(2, '0')}`
}
