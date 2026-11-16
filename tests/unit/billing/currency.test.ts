import { describe, expect, it } from 'vitest'
import { parseCnyToFen, formatCny } from '@/lib/billing/currency'

describe('CNY decimal input and integer fen', () => {
  it('represents one fen and decimal amounts exactly without floating multiplication', () => {
    expect(parseCnyToFen('0.01')).toBe(1)
    expect(parseCnyToFen('0.29')).toBe(29)
    expect(parseCnyToFen('10')).toBe(1000)
    expect(parseCnyToFen('10.10')).toBe(1010)
    expect(formatCny(1)).toBe('¥0.01')
    expect(formatCny(1000)).toBe('¥10.00')
    expect(formatCny(-29)).toBe('-¥0.29')
  })
  it('rejects sub-fen, exponent, negative, nondecimal and overflowing input', () => {
    for (const value of ['0.001', '1e2', '-1', 'NaN', 'Infinity', '21474836.48']) {
      expect(() => parseCnyToFen(value)).toThrow()
    }
  })
})
