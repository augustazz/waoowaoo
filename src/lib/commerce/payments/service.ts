import { createHash, randomUUID } from 'node:crypto'
import { Prisma, type PaymentEvent, type PaymentOrder } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { assertCommercialLedgerReady } from '@/lib/billing/storage-unit'
import { grantRechargeAmountInTransaction } from '@/lib/billing/ledger'
import { repayLlmDebtInTransaction } from '@/lib/commerce/llm-settlement'
import { createScopedLogger } from '@/lib/logging/core'
import { CommerceError } from '../errors'
import { requireRechargeProduct } from '../products'
import type { NativePaymentProvider, PaidPayment, VerifiedPaymentEvent } from './types'

const logger = createScopedLogger({ module: 'commerce.payments' })
const transactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }

export function publicPaymentOrder(order: PaymentOrder) {
  return {
    id: order.id, productId: order.productId, amountFen: order.amountFen,
    currency: order.currency, status: order.status, provider: order.provider,
    codeUrl: order.status === 'pending' && order.expiresAt > new Date() ? order.codeUrl : null,
    expiresAt: order.expiresAt.toISOString(), paidAt: order.paidAt?.toISOString() ?? null,
    grantedAt: order.grantedAt?.toISOString() ?? null,
  }
}

export async function createPendingRechargeOrder(input: {
  userId: string; productId: string; requestKey: string;
  merchantId: string; appId: string; provider?: NativePaymentProvider['id'];
}): Promise<PaymentOrder> {
  if (!/^[A-Za-z0-9:_-]{8,128}$/.test(input.requestKey)) throw new CommerceError('IDEMPOTENCY_KEY_INVALID', 400)
  // Never create an external payment order against a ledger that cannot
  // accept the grant yet.
  await assertCommercialLedgerReady(prisma)
  const product = requireRechargeProduct(input.productId)
  const order = await prisma.paymentOrder.upsert({
    where: { userId_requestKey: { userId: input.userId, requestKey: input.requestKey } },
    create: {
      id: randomUUID().replaceAll('-', ''), userId: input.userId, requestKey: input.requestKey,
      productId: product.id, productVersion: product.version, amountFen: product.amountFen,
      currency: product.currency,
      provider: input.provider ?? 'wechat', merchantId: input.merchantId, appId: input.appId,
      expiresAt: new Date(Date.now() + 15 * 60_000),
    },
    update: {},
  })
  if (order.productId !== product.id || order.merchantId !== input.merchantId || order.appId !== input.appId || order.provider !== (input.provider ?? 'wechat')) {
    throw new CommerceError('PAYMENT_REQUEST_CONFLICT', 409)
  }
  return order
}

export async function createRechargeOrder(
  input: { userId: string; productId: string; requestKey: string },
  provider: NativePaymentProvider,
) {
  let order = await createPendingRechargeOrder({ ...input, merchantId: provider.merchantId, appId: provider.appId, provider: provider.id })
  if (order.status !== 'pending' || order.codeUrl || order.expiresAt <= new Date()) return publicPaymentOrder(order)
  // Recover a creation timeout/payment before asking for the same business
  // object again. A paid order may never produce a second checkout.
  const existing = await provider.query(order.id)
  if (existing.status === 'paid') {
    if (existing.payment.orderId !== order.id) throw new CommerceError('PAYMENT_FACT_MISMATCH', 409)
    await confirmQueriedPayment(existing.payment)
    return publicPaymentOrder(await prisma.paymentOrder.findUniqueOrThrow({ where: { id: order.id } }))
  }
  if (existing.status === 'closed') {
    await prisma.paymentOrder.updateMany({ where: { id: order.id, status: 'pending' }, data: { status: 'closed' } })
    return publicPaymentOrder(await prisma.paymentOrder.findUniqueOrThrow({ where: { id: order.id } }))
  }
  // A timeout preserves the same local order and channel business identity.
  const checkout = await provider.create({
    orderId: order.id, description: requireRechargeProduct(order.productId).description,
    amountFen: order.amountFen, currency: order.currency, expiresAt: order.expiresAt,
  })
  await prisma.paymentOrder.updateMany({
    where: { id: order.id, status: 'pending' }, data: { codeUrl: checkout.codeUrl },
  })
  order = await prisma.paymentOrder.findUniqueOrThrow({ where: { id: order.id } })
  return publicPaymentOrder(order)
}

function eventMatches(existing: PaymentEvent, event: VerifiedPaymentEvent): boolean {
  const payment = event.payment
  return existing.payloadHash === event.payloadHash && existing.orderId === payment.orderId
    && existing.providerTransactionId === payment.transactionId && existing.merchantId === payment.merchantId
    && existing.appId === payment.appId && existing.amountFen === payment.amountFen
    && existing.currency === payment.currency && existing.paidAt.getTime() === payment.paidAt.getTime()
}

/** Only the provider's verified wire projection or authenticated query reaches here. */
export async function persistVerifiedPaymentEvent(event: VerifiedPaymentEvent): Promise<string> {
  const payment = event.payment
  await prisma.paymentEvent.createMany({
    data: {
      provider: 'wechat', eventId: event.eventId, payloadHash: event.payloadHash,
      orderId: payment.orderId, providerTransactionId: payment.transactionId,
      merchantId: payment.merchantId, appId: payment.appId, amountFen: payment.amountFen,
      currency: payment.currency, paidAt: payment.paidAt,
    },
    skipDuplicates: true,
  })
  const existing = await prisma.paymentEvent.findUniqueOrThrow({
    where: { provider_eventId: { provider: 'wechat', eventId: event.eventId } },
  })
  if (!eventMatches(existing, event)) throw new CommerceError('PAYMENT_EVENT_REPLAY_CONFLICT', 409)
  return existing.id
}

export async function processPaymentEvent(id: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM payment_events WHERE id = ${id} FOR UPDATE`
      const event = await tx.paymentEvent.findUniqueOrThrow({ where: { id } })
      if (event.status !== 'pending') return
      await tx.$queryRaw`SELECT id FROM payment_orders WHERE id = ${event.orderId} FOR UPDATE`
      const order = await tx.paymentOrder.findUnique({ where: { id: event.orderId } })
      if (!order) throw new CommerceError('PAYMENT_ORDER_NOT_FOUND', 404)
      if (order.provider !== event.provider || order.merchantId !== event.merchantId || order.appId !== event.appId
        || order.amountFen !== event.amountFen || order.currency !== event.currency) {
        throw new CommerceError('PAYMENT_FACT_MISMATCH', 409)
      }
      if (order.providerTransactionId && order.providerTransactionId !== event.providerTransactionId) {
        throw new CommerceError('PAYMENT_TRANSACTION_CONFLICT', 409)
      }
      if (!order.grantedAt) {
        const owner = await tx.user.findUnique({ where: { id: order.userId }, select: { id: true } })
        if (!owner) throw new CommerceError('PAYMENT_OWNER_UNAVAILABLE', 409)
        await grantRechargeAmountInTransaction(tx, { userId: order.userId, amountFen: order.amountFen, orderId: order.id })
        await tx.walletFundingLot.create({
          data: { orderId: order.id, userId: order.userId, amountFen: order.amountFen },
        })
        await repayLlmDebtInTransaction(tx, order.userId, order.id)
        // A confirmed late payment is fulfilled even if local expiry/close won first.
        await tx.paymentOrder.update({
          where: { id: order.id },
          data: { status: 'paid', providerTransactionId: event.providerTransactionId, paidAt: event.paidAt, grantedAt: new Date() },
        })
      }
      await tx.paymentEvent.update({ where: { id }, data: { status: 'processed', processedAt: new Date(), failureCode: null } })
    }, transactionOptions)
  } catch (error) {
    const permanent = error instanceof CommerceError && [
      'PAYMENT_ORDER_NOT_FOUND', 'PAYMENT_FACT_MISMATCH', 'PAYMENT_TRANSACTION_CONFLICT', 'PAYMENT_OWNER_UNAVAILABLE',
    ].includes(error.code)
    await prisma.paymentEvent.updateMany({
      where: { id, status: 'pending' },
      data: {
        status: permanent ? 'rejected' : 'pending', attempts: { increment: 1 },
        nextAttemptAt: new Date(Date.now() + 60_000),
        failureCode: error instanceof CommerceError ? error.code : 'PAYMENT_PROCESSING_FAILED',
      },
    })
    logger.error({ audit: true, action: 'alert.commerce.payment_processing_failed', message: 'verified payment needs recovery', details: { eventId: id, permanent } })
    throw error
  }
}

export async function confirmQueriedPayment(payment: PaidPayment): Promise<void> {
  const canonical = JSON.stringify({ ...payment, paidAt: payment.paidAt.toISOString() })
  const id = await persistVerifiedPaymentEvent({
    eventId: `query:${payment.transactionId}`, payloadHash: createHash('sha256').update(canonical).digest('hex'), payment,
  })
  await processPaymentEvent(id)
}

export async function reconcilePaymentOrder(order: PaymentOrder, provider: NativePaymentProvider): Promise<void> {
  if (order.provider !== provider.id || order.merchantId !== provider.merchantId || order.appId !== provider.appId) {
    throw new CommerceError('PAYMENT_CONFIGURATION_MERCHANT_CHANGED', 409)
  }
  const result = await provider.query(order.id)
  if (result.status === 'paid') {
    if (result.payment.orderId !== order.id) throw new CommerceError('PAYMENT_FACT_MISMATCH', 409)
    await confirmQueriedPayment(result.payment)
  } else if (result.status === 'closed' || (result.status === 'not_found' && order.expiresAt <= new Date())) {
    await prisma.paymentOrder.updateMany({ where: { id: order.id, status: 'pending' }, data: { status: 'closed' } })
  } else if (result.status === 'pending' && order.expiresAt <= new Date()) {
    await provider.close(order.id)
    // Query again next sweep: a close request is not proof of unpaid finality.
  }
  await prisma.paymentOrder.update({
    where: { id: order.id }, data: { nextCheckAt: new Date(Date.now() + 60_000), checkAttempts: { increment: 1 } },
  })
}
