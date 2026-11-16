import { NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rate-limit'
import {
  assertAdminSameOrigin,
  ADMIN_NO_STORE,
  requireCommercialAdmin,
} from '@/lib/admin/require-commercial-admin'
import {
  disableRedemptionBatch,
  resolveRedemptionBatchStatus,
} from '@/lib/commerce/redemption'
import { CommerceError } from '@/lib/commerce/errors'

export const dynamic = 'force-dynamic'

function resolveCodeStatus(code: {
  redeemedAt: Date | null
  disabledAt: Date | null
  expiresAt: Date | null
}): 'redeemed' | 'disabled' | 'expired' | 'active' {
  if (code.redeemedAt) return 'redeemed'
  if (code.disabledAt) return 'disabled'
  if (code.expiresAt && code.expiresAt.getTime() <= Date.now()) return 'expired'
  return 'active'
}

export const GET = apiHandler<{ batchId: string }>(async (_request, context) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth

  const { batchId } = await context.params
  const batch = await prisma.walletRedemptionBatch.findUnique({
    where: { id: batchId },
    include: {
      codes: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          amountFen: true,
          expiresAt: true,
          disabledAt: true,
          redeemedAt: true,
          redeemedBy: true,
          createdAt: true,
        },
      },
    },
  })
  if (!batch) throw new ApiError('NOT_FOUND', { code: 'REDEMPTION_BATCH_NOT_FOUND' })

  return NextResponse.json({
    batch: {
      id: batch.id,
      amountFen: batch.amountFen,
      codeCount: batch.codeCount,
      redeemedCount: batch.redeemedCount,
      status: resolveRedemptionBatchStatus(batch),
      expiresAt: batch.expiresAt?.toISOString() ?? null,
      disabledAt: batch.disabledAt?.toISOString() ?? null,
      createdAt: batch.createdAt.toISOString(),
      createdBy: batch.createdBy,
    },
    codes: batch.codes.map((code) => ({
      id: code.id,
      amountFen: code.amountFen,
      status: resolveCodeStatus(code),
      expiresAt: code.expiresAt?.toISOString() ?? null,
      disabledAt: code.disabledAt?.toISOString() ?? null,
      redeemedAt: code.redeemedAt?.toISOString() ?? null,
      redeemedBy: code.redeemedBy,
      createdAt: code.createdAt.toISOString(),
    })),
  }, { headers: ADMIN_NO_STORE })
})

export const DELETE = apiHandler<{ batchId: string }>(async (request, context) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth
  assertAdminSameOrigin(request)

  const limit = await checkRateLimit('admin:redemption:disable', auth.session.user.id, {
    windowSeconds: 60,
    maxRequests: 20,
  })
  if (limit.limited) {
    return NextResponse.json({ error: { code: 'ADMIN_RATE_LIMITED' } }, {
      status: 429,
      headers: { ...ADMIN_NO_STORE, 'Retry-After': String(limit.retryAfterSeconds) },
    })
  }

  const { batchId } = await context.params
  try {
    const result = await disableRedemptionBatch({
      batchId,
      actorId: auth.session.user.id,
    })
    return NextResponse.json({
      batch: {
        ...result.batch,
        status: resolveRedemptionBatchStatus(result.batch),
      },
      disabledCodeCount: result.disabledCodeCount,
      changed: result.changed,
    }, { headers: ADMIN_NO_STORE })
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
