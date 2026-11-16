import { NextResponse } from 'next/server'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse } from '@/lib/api-auth'
import { prisma } from '@/lib/prisma'
import { requireCommercialAdmin, ADMIN_NO_STORE } from '@/lib/admin/require-commercial-admin'
import { getUserAssistantModelAdminView } from '@/lib/platform-models/user-model-policy'

export const dynamic = 'force-dynamic'

export const GET = apiHandler<{ userId: string }>(async (_request, context) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth

  const { userId } = await context.params
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      createdAt: true,
      balance: {
        select: { balance: true, frozenAmount: true, totalSpent: true },
      },
      llmBillingMeter: {
        select: {
          prepaidMicrofen: true,
          outstandingMicrofen: true,
          totalChargedFen: true,
        },
      },
    },
  })
  if (!user) throw new ApiError('NOT_FOUND', { code: 'USER_NOT_FOUND' })

  const model = await getUserAssistantModelAdminView(userId)
  if (!model) throw new ApiError('NOT_FOUND', { code: 'USER_NOT_FOUND' })

  return NextResponse.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      createdAt: user.createdAt.toISOString(),
      balanceFen: user.balance?.balance ?? 0,
      frozenFen: user.balance?.frozenAmount ?? 0,
      totalSpentFen: user.balance?.totalSpent ?? 0,
      prepaidMicrofen: (user.llmBillingMeter?.prepaidMicrofen ?? BigInt(0)).toString(),
      outstandingMicrofen: (user.llmBillingMeter?.outstandingMicrofen ?? BigInt(0)).toString(),
    },
    model,
  }, { headers: ADMIN_NO_STORE })
})
