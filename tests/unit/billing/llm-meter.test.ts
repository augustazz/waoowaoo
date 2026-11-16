import { describe, expect, it } from 'vitest'
import { finishLlmDebit, planLlmDebit } from '@/lib/commerce/llm-meter'

describe('LLM prepaid rounding: conservation of integer microfen', () => {
  it('charges the ceiling of cumulative usage, independent of call boundaries', () => {
    let prepaid = BigInt(0)
    let charged = 0
    let total = BigInt(0)
    for (const cost of [300_000, 400_000, 500_000, 1, 999_999, 0, 1_000_000]) {
      total += BigInt(cost)
      const plan = planLlmDebit(BigInt(cost), prepaid)
      charged += plan.requiredAmountFen
      const result = finishLlmDebit(BigInt(cost), prepaid, plan.requiredAmountFen)
      prepaid = result.prepaidMicrofen
      expect(result.uncoveredMicrofen).toBe(BigInt(0))
      expect(BigInt(charged) * BigInt(1_000_000)).toBe(total + prepaid)
      expect(charged).toBe(Number((total + BigInt(999_999)) / BigInt(1_000_000)))
    }
  })

  it('records exactly the unfunded amount when whole-fen funds run out', () => {
    const result = finishLlmDebit(BigInt(2_300_000), BigInt(0), 1)
    expect(result).toEqual({ prepaidMicrofen: BigInt(0), uncoveredMicrofen: BigInt(1_300_000) })
    expect(BigInt(1_000_000) + result.uncoveredMicrofen).toBe(BigInt(2_300_000))
  })
})
