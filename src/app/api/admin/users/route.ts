import { NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { requireCommercialAdmin, ADMIN_NO_STORE } from '@/lib/admin/require-commercial-admin'

export const dynamic = 'force-dynamic'

export const GET = apiHandler(async (request) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth

  const query = (request.nextUrl.searchParams.get('query') ?? '').trim()
  if (query.length > 64) throw new ApiError('INVALID_PARAMS', { field: 'query' })

  const pageParam = request.nextUrl.searchParams.get('page')
  const page = pageParam === null ? 1 : Number(pageParam)
  if (!Number.isInteger(page) || page < 1 || page > 10_000) throw new ApiError('INVALID_PARAMS')

  const where = query ? { name: { contains: query } } : {}
  const pageSize = 20
  const [rows, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        name: true,
        email: true,
        createdAt: true,
        balance: {
          select: { balance: true, frozenAmount: true, totalSpent: true },
        },
        modelPolicy: {
          select: { assistantModelKey: true, updatedAt: true },
        },
      },
    }),
    prisma.user.count({ where }),
  ])

  return NextResponse.json({
    users: rows.map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt.toISOString(),
      balanceFen: user.balance?.balance ?? 0,
      frozenFen: user.balance?.frozenAmount ?? 0,
      totalSpentFen: user.balance?.totalSpent ?? 0,
      assistantModelKey: user.modelPolicy?.assistantModelKey ?? null,
      modelUpdatedAt: user.modelPolicy?.updatedAt.toISOString() ?? null,
    })),
    total,
    page,
    pageSize,
  }, { headers: ADMIN_NO_STORE })
})
