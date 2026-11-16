import type { Prisma, PrismaClient } from '@prisma/client'
import { editionServer } from '@/lib/edition/current/server'

/** Only the commercial deployment uses CNY fen; isolated legacy editions keep their own unit. */
export function catalogPriceToLedgerAmount(amount: number): number {
  return amount * (editionServer.edition === 'commercial' ? 10 : 1)
}

export async function assertCommercialLedgerReady(db: Prisma.TransactionClient | PrismaClient): Promise<void> {
  if (editionServer.edition !== 'commercial') return
  // A shared lock lasts to commit for transactional writers. Migration takes
  // the exclusive lock on this row, so no transaction can straddle conversion.
  const rows = await db.$queryRaw<{ unit: string }[]>`SELECT unit FROM billing_storage_versions WHERE id = 'commercial' FOR SHARE`
  if (rows[0]?.unit !== 'CNY_FEN') throw new Error('COMMERCIAL_LEDGER_MIGRATION_REQUIRED')
}
