import { readDeploymentEdition } from '@/lib/deployment/edition'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { hashCanonicalJson } from '@/lib/operation-plan-contract/canonical-json'

const integerColumns: Record<string, string[]> = {
  user_balances: ['balance', 'subscriptionCredits', 'frozenAmount', 'totalSpent'],
  balance_transactions: ['amount', 'balanceAfter'],
  balance_freezes: ['amount', 'subscriptionAmount'],
  wallet_redemption_codes: ['amountFen'],
  llm_billing_meters: ['totalChargedFen'],
  realtime_llm_settlements: ['chargedAmount'],
  usage_costs: ['chargedCredits'],
  subscription_grants: ['credits'],
}
const microColumns: Record<string, string[]> = {
  llm_billing_meters: ['prepaidMicrofen', 'totalRetailMicrofen', 'totalUncoveredMicrofen', 'outstandingMicrofen'],
  realtime_llm_settlements: ['retailMicrofen', 'uncoveredMicrofen'],
}
const metadataKeys = new Set([
  'chargedCost', 'chargedCredits', 'subscriptionCredits', 'rechargeCredits', 'freezeAmount',
  'freezeSubscriptionAmount', 'refundedAmount', 'refundedSubscriptionAmount', 'expiredSubscriptionRefund',
  'quotedCost', 'actualCost', 'cost', 'maxCost', 'actualRetailCredits',
])
function convertMetadata(raw: string | null): string | null {
  if (!raw) return raw
  const parsed: unknown = JSON.parse(raw)
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, metadataKeys.has(key) && typeof entry === 'number' ? entry * 10 : walk(entry)]))
  }
  return JSON.stringify(walk(parsed))
}

/** One transaction, one exclusive unit lock; reruns never multiply twice. */
export async function migrateCommercialMoney(): Promise<'migrated' | 'already_migrated'> {
  if (readDeploymentEdition() !== 'commercial') throw new Error('COMMERCIAL_EDITION_REQUIRED')
  return await prisma.$transaction(migrateCommercialMoneyInTransaction, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 30_000, timeout: 120_000 })
}

export async function migrateCommercialMoneyInTransaction(tx: Prisma.TransactionClient): Promise<'migrated' | 'already_migrated'> {
  const rows = await tx.$queryRaw<{ unit: string }[]>`SELECT unit FROM billing_storage_versions WHERE id = 'commercial' FOR UPDATE`
  if (!rows[0]) throw new Error('COMMERCIAL_LEDGER_SETUP_REQUIRED')
  if (rows[0].unit === 'CNY_FEN') return 'already_migrated'
  if (rows[0].unit !== 'LEGACY_CREDITS') throw new Error(`UNSUPPORTED_LEDGER_UNIT:${rows[0].unit}`)
  // Old task snapshots and paid terms contain credit-denominated promises.
  // Drain these with the old app first, rather than reinterpret their payload.
  if (await tx.balanceFreeze.count({ where: { status: 'pending' } }) > 0
    || await tx.subscription.count({ where: { status: 'active' } }) > 0
    || await tx.task.count({ where: { status: { in: ['queued', 'processing', 'pending', 'running'] } } }) > 0) {
    throw new Error('DRAIN_ACTIVE_TASKS_FREEZES_AND_SUBSCRIPTIONS_BEFORE_CONVERSION')
  }
  for (const [table, columns] of Object.entries(integerColumns)) {
    // Table/column identifiers come only from this fixed internal declaration.
    const overflow = await tx.$queryRawUnsafe<{ count: bigint }[]>(`SELECT COUNT(*) AS count FROM \`${table}\` WHERE ${columns.map((column) => `ABS(\`${column}\`) > 214748364`).join(' OR ')}`)
    if (Number(overflow[0].count) > 0) throw new Error(`MONEY_MIGRATION_INTEGER_OVERFLOW:${table}`)
  }
  for (const [table, columns] of Object.entries(microColumns)) {
    const overflow = await tx.$queryRawUnsafe<{ count: bigint }[]>(`SELECT COUNT(*) AS count FROM \`${table}\` WHERE ${columns.map((column) => `ABS(\`${column}\`) > 922337203685477580`).join(' OR ')}`)
    if (Number(overflow[0].count) > 0) throw new Error(`MONEY_MIGRATION_MICRO_OVERFLOW:${table}`)
  }
  for (const [table, columns] of [...Object.entries(integerColumns), ...Object.entries(microColumns)]) {
    await tx.$executeRawUnsafe(`UPDATE \`${table}\` SET ${columns.map((column) => `\`${column}\` = \`${column}\` * 10`).join(', ')}`)
  }
  await tx.$executeRaw`UPDATE usage_costs SET cost = cost * 10`
  const transactions = await tx.balanceTransaction.findMany({ where: { billingMeta: { not: null } }, select: { id: true, billingMeta: true } })
  for (const row of transactions) await tx.balanceTransaction.update({ where: { id: row.id }, data: { billingMeta: convertMetadata(row.billingMeta) } })
  const freezes = await tx.balanceFreeze.findMany({ where: { metadata: { not: null } }, select: { id: true, metadata: true } })
  for (const row of freezes) await tx.balanceFreeze.update({ where: { id: row.id }, data: { metadata: convertMetadata(row.metadata) } })
  const usages = await tx.realtimeLlmSettlement.findMany({ select: { usageId: true, input: true } })
  for (const fact of usages) {
    const input = fact.input as Record<string, unknown>
    if (typeof input.exactRetailCredits !== 'number') throw new Error('UNEXPECTED_LEGACY_USAGE_INPUT')
    const { exactRetailCredits, ...rest } = input
    const normalized = { ...rest, exactRetailAmount: new Prisma.Decimal(String(exactRetailCredits)).mul(10).toNumber() }
    await tx.realtimeLlmSettlement.update({ where: { usageId: fact.usageId }, data: {
      input: normalized as Prisma.InputJsonValue, identityHash: hashCanonicalJson(normalized),
    } })
  }
  await tx.billingStorageVersion.update({ where: { id: 'commercial' }, data: { unit: 'CNY_FEN' } })
  return 'migrated'
}

