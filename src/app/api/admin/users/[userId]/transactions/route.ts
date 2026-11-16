import { NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { requireCommercialAdmin, ADMIN_NO_STORE } from '@/lib/admin/require-commercial-admin'

export const dynamic = 'force-dynamic'

export const GET = apiHandler<{ userId: string }>(async (request, context) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth

  const { userId } = await context.params
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
  if (!user) throw new ApiError('NOT_FOUND', { code: 'USER_NOT_FOUND' })

  const pageParam = request.nextUrl.searchParams.get('page')
  const page = pageParam === null ? 1 : Number(pageParam)
  if (!Number.isInteger(page) || page < 1 || page > 10_000) throw new ApiError('INVALID_PARAMS')

  const pageSize = 20
  const where = { userId }
  const [rows, total] = await Promise.all([
    prisma.balanceTransaction.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        type: true,
        amount: true,
        balanceAfter: true,
        description: true,
        taskType: true,
        projectId: true,
        createdAt: true,
      },
    }),
    prisma.balanceTransaction.count({ where }),
  ])

  return NextResponse.json({
    transactions: rows.map((row) => ({
      id: row.id,
      type: row.type,
      amountFen: row.amount,
      balanceAfterFen: row.balanceAfter,
      description: row.description,
      action: row.taskType,
      projectId: row.projectId,
      createdAt: row.createdAt.toISOString(),
    })),
    total,
    page,
    pageSize,
  }, { headers: ADMIN_NO_STORE })
})
