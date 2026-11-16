import { NextResponse } from 'next/server'
import { z } from 'zod'
import { apiHandler, ApiError, getIdempotencyKey } from '@/lib/api-errors'
import { isErrorResponse } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { readJsonWithLimit } from '@/lib/http/body-limits'
import { checkRateLimit } from '@/lib/rate-limit'
import {
  assertAdminSameOrigin,
  ADMIN_NO_STORE,
  requireCommercialAdmin,
} from '@/lib/admin/require-commercial-admin'
import {
  issueRedemptionBatch,
  resolveRedemptionBatchStatus,
  type RedemptionBatchStatus,
} from '@/lib/commerce/redemption'
import { CommerceError } from '@/lib/commerce/errors'

export const dynamic = 'force-dynamic'

const STATUSES = ['active', 'partial', 'expired', 'disabled', 'redeemed'] as const

function pageValue(value: string | null, fallback: number, max: number): number {
  if (value === null) return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) throw new ApiError('INVALID_PARAMS')
  return parsed
}

export const GET = apiHandler(async (request) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth

  const page = pageValue(request.nextUrl.searchParams.get('page'), 1, 10_000)
  const pageSize = pageValue(request.nextUrl.searchParams.get('pageSize'), 20, 100)
  const statusParam = request.nextUrl.searchParams.get('status')
  const status = statusParam && STATUSES.includes(statusParam as RedemptionBatchStatus)
    ? statusParam as RedemptionBatchStatus
    : null

  const rows = await prisma.walletRedemptionBatch.findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 500,
  })
  const views = rows.map((batch) => ({
    id: batch.id,
    amountFen: batch.amountFen,
    codeCount: batch.codeCount,
    redeemedCount: batch.redeemedCount,
    status: resolveRedemptionBatchStatus(batch),
    expiresAt: batch.expiresAt?.toISOString() ?? null,
    disabledAt: batch.disabledAt?.toISOString() ?? null,
    createdAt: batch.createdAt.toISOString(),
    createdBy: batch.createdBy,
  }))
  const filtered = status ? views.filter((batch) => batch.status === status) : views
  const total = filtered.length
  return NextResponse.json({
    batches: filtered.slice((page - 1) * pageSize, page * pageSize),
    total,
    page,
    pageSize,
  }, { headers: ADMIN_NO_STORE })
})

const createSchema = z.object({
  amountFen: z.number().int().min(1).max(10_000_000),
  count: z.number().int().min(1).max(100),
  expiresAt: z.string().datetime().optional(),
}).strict()

export const POST = apiHandler(async (request) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth
  assertAdminSameOrigin(request)

  const limit = await checkRateLimit('admin:redemption:issue', auth.session.user.id, {
    windowSeconds: 60,
    maxRequests: 20,
  })
  if (limit.limited) {
    return NextResponse.json({ error: { code: 'ADMIN_RATE_LIMITED' } }, {
      status: 429,
      headers: { ...ADMIN_NO_STORE, 'Retry-After': String(limit.retryAfterSeconds) },
    })
  }

  const requestKey = getIdempotencyKey(request)
  if (!requestKey) throw new ApiError('INVALID_PARAMS', { field: 'Idempotency-Key' })

  const body = createSchema.safeParse(await readJsonWithLimit(request, 2048, 'redemption batch'))
  if (!body.success) throw new ApiError('INVALID_PARAMS')

  try {
    const result = await issueRedemptionBatch({
      amountFen: body.data.amountFen,
      count: body.data.count,
      createdBy: auth.session.user.id,
      requestKey,
      ...(body.data.expiresAt ? { expiresAt: new Date(body.data.expiresAt) } : {}),
    })
    return NextResponse.json({
      batch: {
        ...result.batch,
        status: resolveRedemptionBatchStatus(result.batch),
      },
      codes: result.codes,
      replayed: result.replayed,
    }, { status: result.replayed ? 200 : 201, headers: ADMIN_NO_STORE })
  } catch (error) {
    if (error instanceof CommerceError) {
      return NextResponse.json({ error: { code: error.code } }, {
        status: error.status,
        headers: ADMIN_NO_STORE,
      })
    }
    throw error
  }
})
