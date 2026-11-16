import { randomUUID } from 'node:crypto'
import { issueRedemptionBatch, type IssueRedemptionBatchResult } from './redemption'

export interface CliIssuanceInput {
  readonly amountFen: number
  readonly count: number
  readonly issuer: string
  readonly requestKey?: string
  readonly expiresAt?: Date
}

export interface CliIssuanceOutput {
  readonly batchId: string
  readonly replayed: boolean
  readonly codes: readonly string[] | null
  readonly result: IssueRedemptionBatchResult
}

/**
 * The operator CLI's only issuance path. Keeping it here lets the admin suite
 * prove the CLI writes batches and audit rows without spawning a child process.
 */
export async function runCliIssuance(input: CliIssuanceInput): Promise<CliIssuanceOutput> {
  if (!input.issuer.trim()) throw new Error('--issuer is required for issuance audit')
  const result = await issueRedemptionBatch({
    amountFen: input.amountFen,
    count: input.count,
    createdBy: input.issuer,
    requestKey: input.requestKey ?? `cli:${randomUUID()}`,
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
  })
  return {
    batchId: result.batch.id,
    replayed: result.replayed,
    codes: result.codes,
    result,
  }
}
