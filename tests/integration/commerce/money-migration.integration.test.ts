import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { prisma } from '../../helpers/prisma'
import { migrateCommercialMoneyInTransaction } from '@/lib/commerce/migrate-money'
import { assertCommercialLedgerReady } from '@/lib/billing/storage-unit'

// Exercise the real migration inside an outer transaction, then deliberately
// roll it back so existing isolated-suite accounts cannot be converted twice.
describe('real MySQL currency conversion', () => {
  it('preserves old face value, migrates code/usage, fences unconverted writes and never rescales twice', async () => {
    if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) throw new Error('Currency migration requires an isolated test database')
    const rollback = new Error('rollback currency migration probe')
    await expect(prisma.$transaction(async (tx) => {
      await tx.billingStorageVersion.update({ where: { id: 'commercial' }, data: { unit: 'LEGACY_CREDITS' } })
      await expect(assertCommercialLedgerReady(tx)).rejects.toThrow('COMMERCIAL_LEDGER_MIGRATION_REQUIRED')
      const owner = await tx.user.create({ data: { name: `currency-${randomUUID()}`, email: `currency-${randomUUID()}@example.test` } })
      await tx.userBalance.create({ data: { userId: owner.id, balance: 100, frozenAmount: 0, totalSpent: 1 } })
      const ledger = await tx.balanceTransaction.create({ data: { userId: owner.id, type: 'recharge', amount: 100, balanceAfter: 100, billingMeta: JSON.stringify({ chargedCost: 1, quantity: 7 }) } })
      const code = await tx.walletRedemptionCode.create({ data: { codeHash: randomUUID().replaceAll('-', '').repeat(2), amountFen: 100, createdBy: 'migration-probe' } })
      await tx.llmBillingMeter.create({ data: { userId: owner.id, prepaidMicrofen: BigInt(300000), totalChargedFen: 1 } })
      const usageId = randomUUID()
      await tx.realtimeLlmSettlement.create({ data: {
        usageId, userId: owner.id, projectId: 'system', action: 'assistant.run', model: 'test-model', identityHash: 'legacy',
        retailMicrofen: BigInt(700000), chargedAmount: 1, status: 'settled',
        input: { usageId, exactRetailCredits: 0.7 },
      } })
      expect(await migrateCommercialMoneyInTransaction(tx)).toBe('migrated')
      await expect(assertCommercialLedgerReady(tx)).resolves.toBeUndefined()
      expect((await tx.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(1000) // ¥10 remains ¥10
      const row = await tx.balanceTransaction.findUniqueOrThrow({ where: { id: ledger.id } })
      expect(row.amount).toBe(1000)
      expect(row.balanceAfter).toBe(1000)
      expect(JSON.parse(row.billingMeta!)).toEqual({ chargedCost: 10, quantity: 7 })
      expect((await tx.walletRedemptionCode.findUniqueOrThrow({ where: { id: code.id } })).amountFen).toBe(1000)
      const meter = await tx.llmBillingMeter.findUniqueOrThrow({ where: { userId: owner.id } })
      expect(meter.prepaidMicrofen).toBe(BigInt(3000000))
      expect(meter.totalChargedFen).toBe(10)
      const fact = await tx.realtimeLlmSettlement.findUniqueOrThrow({ where: { usageId } })
      expect(fact.retailMicrofen).toBe(BigInt(7000000))
      expect(fact.input).toEqual({ usageId, exactRetailAmount: 7 })
      expect(await migrateCommercialMoneyInTransaction(tx)).toBe('already_migrated')
      expect((await tx.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(1000)
      throw rollback
    }, { timeout: 30000 })).rejects.toBe(rollback)
  })
})
