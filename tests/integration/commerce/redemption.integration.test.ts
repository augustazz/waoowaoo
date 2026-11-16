import { createHash, randomUUID } from 'node:crypto'
import { createConnection } from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '../../helpers/prisma'
import { createTestUser, seedBalance, createTestProject } from '../../helpers/billing-fixtures'
import { issueRedemptionBatch, redeemAmount } from '@/lib/commerce/redemption'
import { settleRealtimeLlmUsage } from '@/lib/commerce/llm-settlement'

const issuer = `redemption-test:${randomUUID()}`
const userIds: string[] = []
async function user() {
  const owner = await createTestUser()
  userIds.push(owner.id)
  return owner
}
async function issue(amountFen = 100) {
  const result = await issueRedemptionBatch({
    amountFen,
    count: 1,
    createdBy: issuer,
    requestKey: `test:${randomUUID()}`,
  })
  const [code] = result.codes ?? []
  return code
}
beforeAll(async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) throw new Error('Redemption tests require an isolated test database')
  await prisma.$connect()
})
afterAll(async () => {
  const owners = { userId: { in: userIds } }
  await prisma.walletRedemptionCode.deleteMany({ where: { createdBy: issuer } })
  await prisma.walletRedemptionBatch.deleteMany({ where: { createdBy: issuer } })
  await prisma.adminAuditLog.deleteMany({ where: { actorId: issuer } })
  await prisma.realtimeLlmSettlement.deleteMany({ where: owners })
  await prisma.balanceTransaction.deleteMany({ where: owners })
  await prisma.usageCost.deleteMany({ where: owners })
  await prisma.llmBillingMeter.deleteMany({ where: owners })
  await prisma.userBalance.deleteMany({ where: owners })
  await prisma.project.deleteMany({ where: owners })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
  await prisma.$disconnect()
})

describe('real MySQL single-use credit redemption', () => {
  it('grants once across 100 concurrent retries and normalized pasted codes', async () => {
    const owner = await user()
    const code = await issue()
    const results = await Promise.all(Array.from({ length: 100 }, () => redeemAmount(owner.id, ` ${code.toLowerCase().replaceAll('-', ' ')} `)))
    expect(results.filter((result) => result.status === 'redeemed')).toHaveLength(1)
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(100)
    const rows = await prisma.balanceTransaction.findMany({ where: { userId: owner.id } })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ type: 'redemption', amount: 100, balanceAfter: 100, externalOrderId: null })
    expect(JSON.stringify(rows)).not.toContain(code)
    expect(await prisma.walletRedemptionCode.count({ where: { createdBy: issuer, redeemedBy: owner.id, redeemedAt: { not: null } } })).toBe(1)
  })

  it('allows only one of two competing accounts to redeem a bearer code', async () => {
    const [a, b] = await Promise.all([user(), user()])
    const code = await issue(37)
    const outcomes = await Promise.allSettled([redeemAmount(a.id, code), redeemAmount(b.id, code)])
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = outcomes.find((result) => result.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason.code).toBe('REDEMPTION_CODE_USED')
    const balances = await prisma.userBalance.aggregate({ where: { userId: { in: [a.id, b.id] } }, _sum: { balance: true } })
    expect(balances._sum.balance).toBe(37)
    expect(await prisma.balanceTransaction.count({ where: { userId: { in: [a.id, b.id] } } })).toBe(1)
  })

  it('rejects expired, disabled, malformed and unknown codes without a grant', async () => {
    const owner = await user()
    const expired = await issue()
    const disabled = await issue()
    const digest = (code: string) => createHash('sha256').update(code.replaceAll('-', '')).digest('hex')
    await prisma.walletRedemptionCode.update({ where: { codeHash: digest(expired) }, data: { expiresAt: new Date(0) } })
    await prisma.walletRedemptionCode.update({ where: { codeHash: digest(disabled) }, data: { disabledAt: new Date() } })
    await expect(redeemAmount(owner.id, expired)).rejects.toThrow('REDEMPTION_CODE_EXPIRED')
    await expect(redeemAmount(owner.id, disabled)).rejects.toThrow('REDEMPTION_CODE_DISABLED')
    await expect(redeemAmount(owner.id, 'invalid')).rejects.toThrow('REDEMPTION_CODE_INVALID')
    await expect(redeemAmount(owner.id, 'WAO-' + '0'.repeat(32))).rejects.toThrow('REDEMPTION_CODE_INVALID')
    expect(await prisma.balanceTransaction.count({ where: { userId: owner.id } })).toBe(0)
    expect(await prisma.userBalance.count({ where: { userId: owner.id } })).toBe(0)
  })

  it('rolls back both balance and ledger if marking the code used fails, then safely retries', async () => {
    const owner = await user()
    const code = await issue()
    const trigger = `redemption_fault_${randomUUID().replaceAll('-', '')}`
    const wire = await createConnection(process.env.DATABASE_URL!)
    await wire.query(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON wallet_redemption_codes FOR EACH ROW BEGIN IF NEW.redeemedBy = '${owner.id}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected redemption failure'; END IF; END`)
    try {
      await expect(redeemAmount(owner.id, code)).rejects.toThrow()
      expect(await prisma.balanceTransaction.count({ where: { userId: owner.id } })).toBe(0)
      expect(await prisma.userBalance.count({ where: { userId: owner.id } })).toBe(0)
      expect(await prisma.walletRedemptionCode.count({ where: { redeemedBy: owner.id } })).toBe(0)
    } finally { await wire.query(`DROP TRIGGER ${trigger}`); await wire.end() }
    await redeemAmount(owner.id, code)
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(100)
    expect(await prisma.balanceTransaction.count({ where: { userId: owner.id } })).toBe(1)
  })

  it('credits a one-fen redemption exactly once without converting it to points', async () => {
    const owner = await user()
    const code = await issue(1)
    expect(await redeemAmount(owner.id, code)).toEqual({ status: 'redeemed', amountFen: 1 })
    expect(await redeemAmount(owner.id, code)).toEqual({ status: 'already_redeemed', amountFen: 1 })
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(1)
    const row = await prisma.balanceTransaction.findFirstOrThrow({ where: { userId: owner.id } })
    expect(row.amount).toBe(1)
    expect(row.balanceAfter).toBe(1)
  })

  it('pays outstanding usage from redeemed credits in the same transaction', async () => {
    const owner = await user()
    const project = await createTestProject(owner.id)
    await seedBalance(owner.id, 1)
    await settleRealtimeLlmUsage({
      usageId: `redeem-debt:${randomUUID()}`, userId: owner.id, projectId: project.id, action: 'assistant.run',
      exactRetailAmount: 2.3, pricingSource: 'catalog_usage',
      usage: { phase: 'agent_model', modelKey: 'openrouter::anthropic/claude-sonnet-4.6', inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, requestCount: 1, toolCalls: 0 },
    })
    const code = await issue(10)
    await redeemAmount(owner.id, code)
    await redeemAmount(owner.id, code)
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(8)
    const meter = await prisma.llmBillingMeter.findUniqueOrThrow({ where: { userId: owner.id } })
    expect(meter.outstandingMicrofen).toBe(BigInt(0))
    expect(meter.prepaidMicrofen).toBe(BigInt(700_000))
    expect(meter.totalChargedFen).toBe(3)
  })
})
