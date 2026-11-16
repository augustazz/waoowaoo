import { compiledDeploymentEdition } from '@/lib/edition/current/manifest'
import { formatCredits } from '@/lib/billing/credits'
import { formatCny } from '@/lib/billing/currency'
import type { DeploymentEdition } from '@/lib/deployment/edition'

/**
 * Ledger amounts have edition-specific units. Commercial stores integer CNY
 * fen; self-hosted and cloud keep their existing credit unit. Display code
 * must use this helper instead of interpreting every ledger number as credits.
 */
export function isCnyLedger(edition: DeploymentEdition = compiledDeploymentEdition): boolean {
  return edition === 'commercial'
}

export function formatLedgerAmount(
  amount: number,
  edition: DeploymentEdition = compiledDeploymentEdition,
): string {
  return isCnyLedger(edition) ? formatCny(amount) : formatCredits(amount)
}
