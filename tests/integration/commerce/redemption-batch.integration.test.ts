import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '../../helpers/prisma'
import { createTestUser } from '../../helpers/billing-fixtures'
import {
  disableRedemptionBatch,
  issueRedemptionBatch,
  redeemAmount,
  resolveRedemptionBatchStatus,
} from '@/lib/commerce/redemption'

const issuer = `batch-test:${randomUUID()}`
const userIds: string[] = []
async function user() {
  const owner = await createTestUser()
  userIds.push(owner.id)
  return owner
}
async function issue(overrides: Partial<Parameters<typeof issueRedemptionBatch>[0]> = {}) {
  return await issueRedemptionBatch({
    amountFen: 100,
    count: 2,
    createdBy: issuer,
    requestKey: `test:${randomUUID()}`,
    ...overrides,
  })
}

beforeAll(async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) {
    throw new Error('Redemption batch tests require an isolated test database')
  }
  await prisma.$connect()
})

afterAll(async () => {
  const owners = { userId: { in: userIds } }
  await prisma.walletRedemptionCode.deleteMany({ where: { createdBy: issuer } })
  await prisma.walletRedemptionBatch.deleteMany({ where: { createdBy: issuer } })
  await prisma.adminAuditLog.deleteMany({ where: { actorId: issuer } })
  await prisma.balanceTransaction.deleteMany({ where: owners })
  await prisma.userBalance.deleteMany({ where: owners })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
  await prisma.$disconnect()
})

describe('batch-native redemption issuance', () => {
  it('creates one batch, its codes and an audit row in one transaction', async () => {
    const result = await issue({ amountFen: 250, count: 3 })
    expect(result.replayed).toBe(false)
    expect(result.codes).toHaveLength(3)
    expect(new Set(result.codes).size).toBe(3)
    for (const code of result.codes ?? []) expect(code).toMatch(/^WAO(-[A-F0-9]{4}){8}$/)

    const stored = await prisma.walletRedemptionCode.findMany({
      where: { batchId: result.batch.id },
      select: { batchId: true, amountFen: true },
    })
    expect(stored).toHaveLength(3)
    expect(stored.every((row) => row.batchId === result.batch.id && row.amountFen === 250)).toBe(true)
    expect(JSON.stringify(stored)).not.toContain(result.codes?.[0])

    const audit = await prisma.adminAuditLog.findFirstOrThrow({
      where: { targetType: 'WalletRedemptionBatch', targetId: result.batch.id },
    })
    expect(audit).toMatchObject({ actorId: issuer, action: 'redemption.batch.create', result: 'success' })
    expect(JSON.stringify(audit.detail)).not.toContain(result.codes?.[0])
  })

  it('replays the same request without exposing codes again', async () => {
    const requestKey = `test:${randomUUID()}`
    const first = await issue({ requestKey })
    const replay = await issue({ requestKey })
    expect(replay.replayed).toBe(true)
    expect(replay.codes).toBeNull()
    expect(replay.batch.id).toBe(first.batch.id)
    expect(await prisma.walletRedemptionBatch.count({ where: { requestKey, createdBy: issuer } })).toBe(1)
  })

  it('turns a same-key concurrent race into exactly one batch', async () => {
    const requestKey = `test:${randomUUID()}`
    const results = await Promise.all(Array.from({ length: 20 }, () => issue({ requestKey })))
    expect(new Set(results.map((result) => result.batch.id)).size).toBe(1)
    expect(results.filter((result) => result.replayed === false)).toHaveLength(1)
    expect(await prisma.walletRedemptionBatch.count({ where: { requestKey, createdBy: issuer } })).toBe(1)
  })

  it('rejects changed parameters for an existing request key', async () => {
    const requestKey = `test:${randomUUID()}`
    await issue({ requestKey, amountFen: 100 })
    await expect(issue({ requestKey, amountFen: 101 })).rejects.toThrow('REDEMPTION_BATCH_CONFLICT')
    await expect(issue({ requestKey, count: 3 })).rejects.toThrow('REDEMPTION_BATCH_CONFLICT')
  })

  it('rejects invalid amount, count, expiry and request-key bounds', async () => {
    await expect(issue({ amountFen: 0 })).rejects.toThrow('REDEMPTION_ISSUE_INVALID')
    await expect(issue({ amountFen: 10_000_001 })).rejects.toThrow('REDEMPTION_ISSUE_INVALID')
    await expect(issue({ count: 0 })).rejects.toThrow('REDEMPTION_ISSUE_INVALID')
    await expect(issue({ count: 101 })).rejects.toThrow('REDEMPTION_ISSUE_INVALID')
    await expect(issue({ expiresAt: new Date(0) })).rejects.toThrow('REDEMPTION_ISSUE_INVALID')
    await expect(issue({ requestKey: 'short' })).rejects.toThrow('REDEMPTION_ISSUE_INVALID')
  })

  it('increments redeemedCount once and keeps redeemed evidence on disable', async () => {
    const owner = await user()
    const result = await issue({ amountFen: 70, count: 2 })
    const [first, second] = result.codes ?? []

    await redeemAmount(owner.id, first)
    await redeemAmount(owner.id, first)
    expect((await prisma.walletRedemptionBatch.findUniqueOrThrow({ where: { id: result.batch.id } })).redeemedCount).toBe(1)

    const disabled = await disableRedemptionBatch({ batchId: result.batch.id, actorId: issuer })
    expect(disabled.changed).toBe(true)
    expect(disabled.disabledCodeCount).toBe(1)
    await expect(redeemAmount(owner.id, second)).rejects.toThrow('REDEMPTION_CODE_DISABLED')
  })

  it('does not let disable race a redemption into an unrecorded grant', async () => {
    const owner = await user()
    const result = await issue({ amountFen: 40, count: 1 })
    const code = result.codes?.[0] ?? ''
    const [redeemed, disabled] = await Promise.allSettled([
      redeemAmount(owner.id, code),
      disableRedemptionBatch({ batchId: result.batch.id, actorId: issuer }),
    ])
    const balance = (await prisma.userBalance.findUnique({ where: { userId: owner.id } }))?.balance ?? 0
    if (redeemed.status === 'fulfilled') {
      expect(balance).toBe(40)
      expect(disabled.status).toBe('fulfilled')
    } else {
      expect(redeemed.reason.code).toBe('REDEMPTION_CODE_DISABLED')
      expect(balance).toBe(0)
    }
  })

  it('computes batch status with a stable precedence', () => {
    const now = new Date('2026-01-01T00:00:00Z')
    expect(resolveRedemptionBatchStatus({ codeCount: 2, redeemedCount: 2, disabledAt: now, expiresAt: now, now })).toBe('redeemed')
    expect(resolveRedemptionBatchStatus({ codeCount: 2, redeemedCount: 0, disabledAt: now, expiresAt: now, now })).toBe('disabled')
    expect(resolveRedemptionBatchStatus({ codeCount: 2, redeemedCount: 0, disabledAt: null, expiresAt: now, now })).toBe('expired')
    expect(resolveRedemptionBatchStatus({ codeCount: 2, redeemedCount: 1, disabledAt: null, expiresAt: null, now })).toBe('partial')
    expect(resolveRedemptionBatchStatus({ codeCount: 2, redeemedCount: 0, disabledAt: null, expiresAt: null, now })).toBe('active')
  })
})
