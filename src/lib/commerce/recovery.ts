import { prisma } from '@/lib/prisma'
import { createScopedLogger } from '@/lib/logging/core'
import { processRealtimeLlmUsage } from './llm-settlement'
import { processPaymentEvent, reconcilePaymentOrder } from './payments/service'
import { createNativePaymentProvider } from './payments/provider'

const logger = createScopedLogger({ module: 'commerce.recovery' })

/** One bounded sweep. Multiple workers may replay: the financial owners lock. */
export async function recoverCommerce() {
  const now = new Date()
  const [events, usage, orders] = await Promise.all([
    prisma.paymentEvent.findMany({ where: { status: 'pending', nextAttemptAt: { lte: now } }, orderBy: { nextAttemptAt: 'asc' }, take: 25 }),
    prisma.realtimeLlmSettlement.findMany({ where: { status: 'pending', nextAttemptAt: { lte: now } }, orderBy: { nextAttemptAt: 'asc' }, take: 25 }),
    prisma.paymentOrder.findMany({ where: { status: 'pending', nextCheckAt: { lte: now } }, orderBy: { nextCheckAt: 'asc' }, take: 25 }),
  ])
  const counts = { payments: 0, usage: 0, orders: 0, failed: 0 }
  for (const event of events) {
    try { await processPaymentEvent(event.id); counts.payments++ } catch { counts.failed++ }
  }
  for (const fact of usage) {
    try { await processRealtimeLlmUsage(fact.usageId); counts.usage++ } catch {
      counts.failed++
      logger.error({ audit: true, action: 'alert.commerce.usage_recovery_failed', message: 'usage remains pending', details: { usageId: fact.usageId } })
    }
  }
  if (orders.length) {
    const provider = createNativePaymentProvider()
    for (const order of orders) {
      try { await reconcilePaymentOrder(order, provider); counts.orders++ } catch {
        counts.failed++
        await prisma.paymentOrder.update({
          where: { id: order.id }, data: { nextCheckAt: new Date(Date.now() + 60_000), checkAttempts: { increment: 1 } },
        })
        logger.error({ audit: true, action: 'alert.commerce.order_recovery_failed', message: 'payment order needs another query', details: { orderId: order.id } })
      }
    }
  }
  return counts
}
