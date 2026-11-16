import { randomUUID } from 'node:crypto'
import { createConnection } from 'mysql2/promise'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '../../helpers/prisma'
import { createTestProject, createTestUser, seedBalance } from '../../helpers/billing-fixtures'
import { appId, merchantId, paymentProvider, paymentWebhook } from '../../helpers/commerce-wire'
import { createPendingRechargeOrder, persistVerifiedPaymentEvent, processPaymentEvent } from '@/lib/commerce/payments/service'
import { assertLlmSpendableBalance, enqueueRealtimeLlmUsage, processRealtimeLlmUsage, settleRealtimeLlmUsage } from '@/lib/commerce/llm-settlement'
import type { RealtimeLlmSettlementInput } from '@/lib/edition/contracts/billing'

const userIds: string[] = []
async function user() {
  const result = await createTestUser()
  userIds.push(result.id)
  return result
}
async function order(userId: string) {
  return await createPendingRechargeOrder({ userId, productId: 'recharge-cny-100', requestKey: randomUUID(), merchantId, appId })
}
async function event(orderId: string, amountFen = 10_000) {
  const wire = paymentWebhook({ orderId, eventId: randomUUID(), transactionId: randomUUID(), amountFen })
  return await persistVerifiedPaymentEvent(paymentProvider().verifyWebhook(wire.headers, wire.body))
}
function usage(userId: string, projectId: string, price: number): RealtimeLlmSettlementInput {
  return {
    usageId: `llm-test:${randomUUID()}`, userId, projectId, action: 'assistant.run',
    exactRetailAmount: price, pricingSource: 'catalog_usage',
    usage: { phase: 'agent_model', modelKey: 'openrouter::anthropic/claude-sonnet-4.6', inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, requestCount: 1, toolCalls: 0 },
  }
}

beforeAll(async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) throw new Error('Commerce integration requires an isolated test database')
  await prisma.$connect()
})

afterAll(async () => {
  const owners = { userId: { in: userIds } }
  const orders = await prisma.paymentOrder.findMany({ where: owners, select: { id: true } })
  await prisma.paymentEvent.deleteMany({ where: { orderId: { in: orders.map((row) => row.id) } } })
  await prisma.walletFundingLot.deleteMany({ where: owners })
  await prisma.paymentOrder.deleteMany({ where: owners })
  await prisma.realtimeLlmSettlement.deleteMany({ where: owners })
  await prisma.balanceTransaction.deleteMany({ where: owners })
  await prisma.usageCost.deleteMany({ where: owners })
  await prisma.llmBillingMeter.deleteMany({ where: owners })
  await prisma.userBalance.deleteMany({ where: owners })
  await prisma.project.deleteMany({ where: owners })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
  await prisma.$disconnect()
})

describe('real MySQL payment fulfillment and LLM conservation', () => {
  it('processes 100 concurrent callback replays with one grant', async () => {
    const owner = await user()
    const payment = await order(owner.id)
    const id = await event(payment.id)
    await Promise.all(Array.from({ length: 100 }, () => processPaymentEvent(id)))
    const balance = await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })
    expect(balance.balance).toBe(10000)
    expect(await prisma.balanceTransaction.count({ where: { userId: owner.id, type: 'recharge' } })).toBe(1)
    expect(await prisma.walletFundingLot.count({ where: { orderId: payment.id } })).toBe(1)
    expect((await prisma.paymentOrder.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe('paid')
  })

  it('deduplicates separately identified verified events for the same transaction', async () => {
    const owner = await user()
    const payment = await order(owner.id)
    const wire = paymentWebhook({ orderId: payment.id, amountFen: 10_000, eventId: randomUUID(), transactionId: randomUUID() })
    const verified = paymentProvider().verifyWebhook(wire.headers, wire.body)
    const first = await persistVerifiedPaymentEvent(verified)
    const second = await persistVerifiedPaymentEvent({ ...verified, eventId: randomUUID() })
    await Promise.all([processPaymentEvent(first), processPaymentEvent(second)])
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(10000)
    expect(await prisma.balanceTransaction.count({ where: { userId: owner.id } })).toBe(1)
  })

  it('rejects a signed payment with the wrong amount without partial fulfillment', async () => {
    const owner = await user()
    const payment = await order(owner.id)
    const id = await event(payment.id, 1000)
    await expect(processPaymentEvent(id)).rejects.toThrow('PAYMENT_FACT_MISMATCH')
    expect(await prisma.balanceTransaction.count({ where: { userId: owner.id } })).toBe(0)
    expect(await prisma.walletFundingLot.count({ where: { orderId: payment.id } })).toBe(0)
    expect((await prisma.paymentEvent.findUniqueOrThrow({ where: { id } })).status).toBe('rejected')
  })

  it('rolls back a grant on database failure and replays the persisted event', async () => {
    const owner = await user()
    const payment = await order(owner.id)
    const id = await event(payment.id)
    const trigger = `commerce_fault_${payment.id}`
    // MySQL CREATE TRIGGER requires the text protocol, not Prisma's prepared statements.
    const wire = await createConnection(process.env.DATABASE_URL!)
    await wire.query(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON payment_orders FOR EACH ROW BEGIN IF NEW.id = '${payment.id}' AND NEW.status = 'paid' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'injected database failure'; END IF; END`)
    try {
      await expect(processPaymentEvent(id)).rejects.toThrow()
      expect(await prisma.balanceTransaction.count({ where: { userId: owner.id } })).toBe(0)
      expect(await prisma.walletFundingLot.count({ where: { orderId: payment.id } })).toBe(0)
      expect((await prisma.paymentEvent.findUniqueOrThrow({ where: { id } })).status).toBe('pending')
    } finally { await wire.query(`DROP TRIGGER ${trigger}`); await wire.end() }
    await processPaymentEvent(id)
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(10000)
    expect(await prisma.balanceTransaction.count({ where: { userId: owner.id } })).toBe(1)
  })

  it('fulfills a confirmed late payment even after local closure', async () => {
    const owner = await user()
    const payment = await order(owner.id)
    await prisma.paymentOrder.update({ where: { id: payment.id }, data: { status: 'closed', expiresAt: new Date(0) } })
    await processPaymentEvent(await event(payment.id))
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(10000)
  })

  it('rejects changed request or event identities', async () => {
    const owner = await user()
    const payment = await order(owner.id)
    await expect(createPendingRechargeOrder({ userId: owner.id, productId: 'recharge-cny-10', requestKey: payment.requestKey, merchantId, appId })).rejects.toThrow('PAYMENT_REQUEST_CONFLICT')
    const wire = paymentWebhook({ orderId: payment.id, amountFen: 10_000, eventId: randomUUID(), transactionId: randomUUID() })
    const verified = paymentProvider().verifyWebhook(wire.headers, wire.body)
    await persistVerifiedPaymentEvent(verified)
    await expect(persistVerifiedPaymentEvent({ ...verified, payment: { ...verified.payment, amountFen: 10 } })).rejects.toThrow('PAYMENT_EVENT_REPLAY_CONFLICT')
  })

  it('settles 100 concurrent small usages for exactly one integer credit', async () => {
    const owner = await user()
    const project = await createTestProject(owner.id)
    await seedBalance(owner.id, 100)
    await Promise.all(Array.from({ length: 100 }, () => settleRealtimeLlmUsage(usage(owner.id, project.id, 0.01))))
    const balance = await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })
    const meter = await prisma.llmBillingMeter.findUniqueOrThrow({ where: { userId: owner.id } })
    expect(balance.balance).toBe(99)
    expect(balance.totalSpent).toBe(1)
    expect(meter.totalRetailMicrofen).toBe(BigInt(1_000_000))
    expect(meter.prepaidMicrofen).toBe(BigInt(0))
    expect(await prisma.usageCost.count({ where: { userId: owner.id } })).toBe(100)
  })

  it('recovers persisted usage without a model retry and rejects divergent replay', async () => {
    const owner = await user()
    const project = await createTestProject(owner.id)
    await seedBalance(owner.id, 10)
    const input = usage(owner.id, project.id, 0.3)
    await enqueueRealtimeLlmUsage(input)
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(10)
    await Promise.all(Array.from({ length: 10 }, () => processRealtimeLlmUsage(input.usageId)))
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(9)
    expect(await prisma.usageCost.count({ where: { userId: owner.id } })).toBe(1)
    await expect(settleRealtimeLlmUsage({ ...input, exactRetailAmount: 0.4 })).rejects.toThrow('LLM_USAGE_REPLAY_CONFLICT')
  })

  it('blocks uncovered usage and repays debt atomically from the next recharge', async () => {
    const owner = await user()
    const project = await createTestProject(owner.id)
    await seedBalance(owner.id, 1)
    const result = await settleRealtimeLlmUsage(usage(owner.id, project.id, 2.3))
    expect(result.uncoveredMicrofen).toBe(BigInt(1_300_000))
    await expect(assertLlmSpendableBalance(owner.id)).rejects.toThrow('INSUFFICIENT_CREDITS')
    const payment = await createPendingRechargeOrder({ userId: owner.id, productId: 'recharge-cny-10', requestKey: randomUUID(), merchantId, appId })
    const id = await event(payment.id, 1000)
    await processPaymentEvent(id)
    await processPaymentEvent(id)
    const meter = await prisma.llmBillingMeter.findUniqueOrThrow({ where: { userId: owner.id } })
    expect(meter.outstandingMicrofen).toBe(BigInt(0))
    expect(meter.prepaidMicrofen).toBe(BigInt(700_000))
    expect(meter.totalChargedFen).toBe(3)
    expect((await prisma.userBalance.findUniqueOrThrow({ where: { userId: owner.id } })).balance).toBe(998)
    await expect(assertLlmSpendableBalance(owner.id)).resolves.toBeUndefined()
  })
})
