import { prisma } from '@/lib/prisma'
import { CommerceError } from '../errors'
import type { NativePaymentProvider } from './types'
import { createWechatPaymentProvider } from './wechat'

export function isDemoPayment(): boolean {
  const demo = process.env.COMMERCIAL_PAYMENT_PROVIDER === 'demo'
  if (demo && process.env.NODE_ENV !== 'development') throw new CommerceError('DEMO_PAYMENTS_REQUIRE_DEVELOPMENT', 503)
  return demo
}

/** Pre-payment UI preview only: no cash confirmation or credit grant exists. */
export function createNativePaymentProvider(): NativePaymentProvider {
  if (!isDemoPayment()) return createWechatPaymentProvider()
  return {
    id: 'demo', merchantId: 'local-demo', appId: 'local-demo',
    async create(input) { return { codeUrl: `waoowaoo-demo://payment/${input.orderId}` } },
    async query(orderId) {
      const order = await prisma.paymentOrder.findFirst({ where: { id: orderId, provider: 'demo' }, select: { expiresAt: true } })
      if (!order) return { status: 'not_found' }
      return { status: order.expiresAt <= new Date() ? 'closed' : 'pending' }
    },
    async close() { /* expiry is observed by query; no external payment exists */ },
    verifyWebhook() { throw new CommerceError('DEMO_PAYMENTS_CANNOT_CONFIRM_PAYMENT', 403) },
  }
}
