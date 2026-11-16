import type { Prisma } from '@prisma/client'
import type { LlmUsageFact } from '@/lib/billing/llm-usage'

export interface RealtimeLlmSettlementInput {
  readonly usageId: string
  readonly projectId: string
  readonly userId: string
  readonly action: string
  readonly usage: LlmUsageFact
  /** Commercial uses exact fen, including sub-fen fractions before cumulative settlement. */
  readonly exactRetailAmount: number
  readonly pricingSource: 'openrouter_reported_cost' | 'catalog_usage'
  readonly metadata?: Record<string, unknown>
}

export interface RealtimeLlmSettlementResult {
  readonly status: 'settled' | 'already_settled' | 'ignored'
  /** Commercial uses exact fen, including sub-fen fractions before cumulative settlement. */
  readonly exactRetailAmount: number
  readonly chargedAmount: number
  readonly uncoveredMicrofen: bigint
}

export interface EditionBillingContract {
  applySignupGrant(tx: Prisma.TransactionClient, userId: string): Promise<void>
  assertLlmSpendableBalance(userId: string): Promise<void>
  settleRealtimeLlmUsage(
    input: RealtimeLlmSettlementInput,
  ): Promise<RealtimeLlmSettlementResult>
}
