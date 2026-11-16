import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '../../helpers/prisma'
import { runCliIssuance } from '@/lib/commerce/cli-issuance'

const issuer = `admin-cli-test:${randomUUID()}`

beforeAll(async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) {
    throw new Error('Admin CLI issuance tests require an isolated test database')
  }
  await prisma.$connect()
})

afterAll(async () => {
  await prisma.walletRedemptionCode.deleteMany({ where: { createdBy: issuer } })
  await prisma.walletRedemptionBatch.deleteMany({ where: { createdBy: issuer } })
  await prisma.adminAuditLog.deleteMany({ where: { actorId: issuer } })
  await prisma.$disconnect()
})

describe('operator CLI issuance', () => {
  it('issues through the same batch service as the admin API', async () => {
    const requestKey = `cli:${randomUUID()}`
    const issued = await runCliIssuance({
      amountFen: 123,
      count: 2,
      issuer,
      requestKey,
    })

    expect(issued.replayed).toBe(false)
    expect(issued.batchId).toBeTruthy()
    expect(issued.codes).toHaveLength(2)
    expect(await prisma.walletRedemptionCode.count({
      where: { createdBy: issuer, batchId: issued.batchId },
    })).toBe(2)
    expect(await prisma.walletRedemptionCode.count({
      where: { createdBy: issuer, batchId: null },
    })).toBe(0)
    expect(await prisma.adminAuditLog.count({
      where: { actorId: issuer, action: 'redemption.batch.create', targetId: issued.batchId },
    })).toBe(1)

    const replay = await runCliIssuance({ amountFen: 123, count: 2, issuer, requestKey })
    expect(replay).toMatchObject({ batchId: issued.batchId, replayed: true, codes: null })
    expect(await prisma.walletRedemptionBatch.count({ where: { createdBy: issuer, requestKey } })).toBe(1)
  })
})
