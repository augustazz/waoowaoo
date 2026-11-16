import type { EditionBillingContract } from '@/lib/edition/contracts/billing'
import { assertLlmSpendableBalance, settleRealtimeLlmUsage } from '@/lib/commerce/llm-settlement'
import { isDemoPayment } from '@/lib/commerce/payments/provider'
import { editionBilling as selfHosted } from '@/editions/self-hosted/billing'

export const editionBilling = {
  async applySignupGrant() { /* M1 has no promotional balance grants. */ },
  async assertLlmSpendableBalance(userId) {
    if (!isDemoPayment()) await assertLlmSpendableBalance(userId)
  },
  async settleRealtimeLlmUsage(input) {
    return isDemoPayment() ? selfHosted.settleRealtimeLlmUsage(input) : settleRealtimeLlmUsage(input)
  },
} satisfies EditionBillingContract
