import { NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { requireCommercialAdmin, ADMIN_NO_STORE } from '@/lib/admin/require-commercial-admin'

export const dynamic = 'force-dynamic'

export const GET = apiHandler(async (request) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth

  const pageParam = request.nextUrl.searchParams.get('page')
  const page = pageParam === null ? 1 : Number(pageParam)
  if (!Number.isInteger(page) || page < 1 || page > 10_000) throw new ApiError('INVALID_PARAMS')

  const pageSize = 30
  const [rows, total] = await Promise.all([
    prisma.adminAuditLog.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.adminAuditLog.count(),
  ])

  return NextResponse.json({
    logs: rows.map((row) => ({
      id: row.id,
      actorId: row.actorId,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      result: row.result,
      detail: row.detail,
      createdAt: row.createdAt.toISOString(),
    })),
    total,
    page,
    pageSize,
  }, { headers: ADMIN_NO_STORE })
})
