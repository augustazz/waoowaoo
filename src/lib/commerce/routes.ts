import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { apiHandler, ApiError, getIdempotencyKey } from '@/lib/api-errors'
import { requireUserAuth, isErrorResponse } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { readJsonWithLimit, readRequestBufferWithLimit } from '@/lib/http/body-limits'
import { getBalance } from '@/lib/billing/ledger'
import { getUserCostDetails, projectPublicBillingMeta } from '@/lib/billing/reporting'
import type { EditionRequestHandler, EditionRouteParams } from '@/lib/edition/contracts/routes'
import { checkRateLimit } from '@/lib/rate-limit'
import { redeemAmount } from './redemption'
import { CommerceError } from './errors'
import { rechargeProducts } from './products'
import { createWechatPaymentProvider, paymentsEnabled } from './payments/wechat'
import { createNativePaymentProvider, isDemoPayment } from './payments/provider'
import { createRechargeOrder, persistVerifiedPaymentEvent, processPaymentEvent, publicPaymentOrder } from './payments/service'

function route<P extends EditionRouteParams = EditionRouteParams>(handler: EditionRequestHandler<P>): EditionRequestHandler<P> {
  return apiHandler<P>(async (request, context) => {
    try { return await handler(request, context) } catch (error) {
      if (!(error instanceof CommerceError)) throw error
      return NextResponse.json({ error: { code: error.code, message: error.code } }, { status: error.status })
    }
  })
}

function assertSameOrigin(request: NextRequest): void {
  let expected: string
  try { expected = new URL(process.env.NEXTAUTH_URL || '').origin } catch { throw new CommerceError('SITE_ORIGIN_REQUIRED', 503) }
  if (request.headers.get('origin') !== expected) throw new CommerceError('ORIGIN_FORBIDDEN', 403)
}

function pageNumber(value: string | null, fallback: number, maximum: number): number {
  if (value === null) return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) throw new ApiError('INVALID_PARAMS')
  return parsed
}

export const paymentsRechargeConfigGet = route(async () => {
  return NextResponse.json({ enabled: paymentsEnabled(), provider: isDemoPayment() ? 'demo' : 'wechat', products: rechargeProducts })
})

export const paymentsOrderPost = route(async (request) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  assertSameOrigin(request)
  if (!paymentsEnabled()) throw new CommerceError('PAYMENTS_DISABLED', 503)
  const body = z.object({ productId: z.string().min(1).max(64) }).strict().safeParse(await readJsonWithLimit(request, 2048, 'payment order'))
  if (!body.success) throw new ApiError('INVALID_PARAMS')
  return NextResponse.json(await createRechargeOrder({
    userId: auth.session.user.id, productId: body.data.productId, requestKey: getIdempotencyKey(request) || '',
  }, createNativePaymentProvider()), { status: 201, headers: { 'Cache-Control': 'no-store' } })
})

export const paymentsOrderGet = route<{ orderId: string }>(async (request, context) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const { orderId } = await context.params
  const order = await prisma.paymentOrder.findFirst({ where: { id: orderId, userId: auth.session.user.id } })
  if (!order) throw new CommerceError('PAYMENT_ORDER_NOT_FOUND', 404)
  return NextResponse.json(publicPaymentOrder(order), { headers: { 'Cache-Control': 'no-store' } })
})

export const paymentsWechatWebhookPost = route(async (request) => {
  const body = (await readRequestBufferWithLimit(request, 128 * 1024, 'payment webhook')).toString('utf8')
  const event = createWechatPaymentProvider().verifyWebhook(request.headers, body)
  const id = await persistVerifiedPaymentEvent(event)
  // Persistence is the ACK boundary. A ledger error remains in the inbox and
  // recovery retries it; a callback replay can also finish the same transaction.
  try { await processPaymentEvent(id) } catch { /* processor logs the durable failure */ }
  return new Response(null, { status: 204 })
})

export const userBalanceGet = route(async () => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const [balance, meter] = await Promise.all([
    getBalance(auth.session.user.id), prisma.llmBillingMeter.findUnique({ where: { userId: auth.session.user.id } }),
  ])
  return NextResponse.json({
    balanceFen: balance.balance, frozenFen: balance.frozenAmount, totalSpentFen: balance.totalSpent, currency: 'CNY',
    prepaidMicrofen: (meter?.prepaidMicrofen ?? BigInt(0)).toString(),
    outstandingMicrofen: (meter?.outstandingMicrofen ?? BigInt(0)).toString(),
  }, { headers: { 'Cache-Control': 'no-store' } })
})

export const userTransactionsGet = route(async (request) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const page = pageNumber(request.nextUrl.searchParams.get('page'), 1, 10_000)
  const pageSize = pageNumber(request.nextUrl.searchParams.get('pageSize'), 20, 100)
  const where = { userId: auth.session.user.id }
  const [rows, total] = await Promise.all([
    prisma.balanceTransaction.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: pageSize, skip: (page - 1) * pageSize }),
    prisma.balanceTransaction.count({ where }),
  ])
  return NextResponse.json({ transactions: rows.map((row) => {
    let metadata: Record<string, unknown> | null = null
    try { metadata = z.record(z.string(), z.unknown()).parse(JSON.parse(row.billingMeta || 'null')) } catch { /* old audit-only rows have no public metadata */ }
    return {
      id: row.id, type: row.type, amountFen: row.amount, balanceAfterFen: row.balanceAfter,
      action: row.taskType, billingMeta: projectPublicBillingMeta(metadata), createdAt: row.createdAt.toISOString(),
    }
  }), total, page, pageSize }, { headers: { 'Cache-Control': 'no-store' } })
})

export const userCostsGet = route(async () => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  const groups = await prisma.usageCost.groupBy({ where: { userId: auth.session.user.id }, by: ['projectId'], _sum: { cost: true }, _count: true })
  const projects = await prisma.project.findMany({ where: { userId: auth.session.user.id, id: { in: groups.map((row) => row.projectId) } }, select: { id: true, name: true } })
  const names = new Map(projects.map((project) => [project.id, project.name]))
  const byProject = groups.map((row) => ({ projectId: row.projectId, projectName: names.get(row.projectId) ?? null, totalCost: Number(row._sum.cost ?? 0), recordCount: row._count }))
  return NextResponse.json({ total: byProject.reduce((sum, row) => sum + row.totalCost, 0), byProject }, { headers: { 'Cache-Control': 'no-store' } })
})

export const userCostDetailsGet = route(async (request) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  return NextResponse.json(await getUserCostDetails(auth.session.user.id,
    pageNumber(request.nextUrl.searchParams.get('page'), 1, 10_000),
    pageNumber(request.nextUrl.searchParams.get('pageSize'), 20, 100),
    request.nextUrl.searchParams.get('projectId') || undefined,
  ), { headers: { 'Cache-Control': 'no-store' } })
})

export const walletRedeemPost = route(async (request) => {
  const auth = await requireUserAuth()
  if (isErrorResponse(auth)) return auth
  assertSameOrigin(request)
  const limit = await checkRateLimit('wallet:redeem', auth.session.user.id, { windowSeconds: 60, maxRequests: 10 })
  if (limit.limited) return NextResponse.json({ error: { code: 'REDEMPTION_RATE_LIMITED' } }, {
    status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds), 'Cache-Control': 'no-store' },
  })
  const body = z.object({ code: z.string().min(1).max(128) }).strict().safeParse(await readJsonWithLimit(request, 2048, 'wallet redemption'))
  if (!body.success) throw new CommerceError('REDEMPTION_CODE_INVALID', 400)
  return NextResponse.json(await redeemAmount(auth.session.user.id, body.data.code), { headers: { 'Cache-Control': 'no-store' } })
})
