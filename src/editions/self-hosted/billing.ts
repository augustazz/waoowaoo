import type { EditionBillingContract } from '@/lib/edition/contracts/billing'

export const editionBilling = {
  async applySignupGrant() {},
  async assertLlmSpendableBalance() {},
  async settleRealtimeLlmUsage(input) {
    return {
      status: 'ignored',
      exactRetailAmount: input.exactRetailAmount,
      chargedAmount: 0,
      uncoveredMicrofen: BigInt(0),
    }
  },
} satisfies EditionBillingContract
