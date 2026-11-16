import { Prisma } from '@prisma/client'
import { prisma } from '../src/lib/prisma'
import { assertCommercialLedgerReady } from '../src/lib/billing/storage-unit'

/**
 * One-time, idempotent backfill for codes issued before batches existed.
 *
 * The management UI can only list and disable codes through a batch, so each
 * legacy code gets a single-code batch. Existing code rows keep their amount,
 * expiry, disabled state and redemption evidence untouched.
 */
async function main() {
  if (process.env.DEPLOYMENT_EDITION !== 'commercial') {
    throw new Error('Commercial edition required')
  }
  await assertCommercialLedgerReady(prisma)

  const codes = await prisma.walletRedemptionCode.findMany({
    where: { batchId: null },
    select: {
      id: true,
      createdBy: true,
      amountFen: true,
      expiresAt: true,
      disabledAt: true,
      redeemedAt: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  })

  let migrated = 0
  for (const code of codes) {
    await prisma.$transaction(async (tx) => {
      const requestKey = `legacy:${code.id}`
      const existing = await tx.walletRedemptionBatch.findUnique({
        where: { createdBy_requestKey: { createdBy: code.createdBy, requestKey } },
      })
      const batch = existing ?? await tx.walletRedemptionBatch.create({
        data: {
          requestKey,
          createdBy: code.createdBy,
          amountFen: code.amountFen,
          codeCount: 1,
          redeemedCount: code.redeemedAt ? 1 : 0,
          expiresAt: code.expiresAt,
          disabledAt: code.disabledAt,
          createdAt: code.createdAt,
        },
      })
      await tx.walletRedemptionCode.updateMany({
        where: { id: code.id, batchId: null },
        data: { batchId: batch.id },
      })
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 30_000, timeout: 30_000 })
    migrated += 1
  }

  process.stdout.write(JSON.stringify({ scanned: codes.length, migrated }) + '\n')
}

main().catch((error) => {
  const reason = error instanceof Error ? error.message : 'unknown error'
  process.stderr.write(`Redemption batch backfill failed (${reason}).\n`)
  process.exitCode = 1
}).finally(async () => {
  await prisma.$disconnect()
})
