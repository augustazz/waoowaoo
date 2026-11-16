import { NextResponse } from 'next/server'
import { z } from 'zod'
import { apiHandler, ApiError } from '@/lib/api-errors'
import { isErrorResponse } from '@/lib/api-auth'
import { readJsonWithLimit } from '@/lib/http/body-limits'
import { checkRateLimit } from '@/lib/rate-limit'
import {
  assertAdminSameOrigin,
  ADMIN_NO_STORE,
  requireCommercialAdmin,
} from '@/lib/admin/require-commercial-admin'
import { AssistantModelUnavailableError } from '@/lib/platform-models/assistant-availability'
import {
  clearUserAssistantModelPolicy,
  getUserAssistantModelAdminView,
  setUserAssistantModelPolicy,
  UserModelPolicyError,
} from '@/lib/platform-models/user-model-policy'

export const dynamic = 'force-dynamic'

async function rateLimitWrite(userId: string): Promise<NextResponse | null> {
  const limit = await checkRateLimit('admin:user:model', userId, {
    windowSeconds: 60,
    maxRequests: 30,
  })
  if (!limit.limited) return null
  return NextResponse.json({ error: { code: 'ADMIN_RATE_LIMITED' } }, {
    status: 429,
    headers: { ...ADMIN_NO_STORE, 'Retry-After': String(limit.retryAfterSeconds) },
  })
}

function modelErrorResponse(error: unknown): NextResponse | null {
  if (error instanceof AssistantModelUnavailableError) {
    return NextResponse.json({ error: { code: 'ASSISTANT_MODEL_UNAVAILABLE', reason: error.reason } }, {
      status: 400,
      headers: ADMIN_NO_STORE,
    })
  }
  if (error instanceof UserModelPolicyError) {
    return NextResponse.json({ error: { code: error.code } }, {
      status: error.status,
      headers: ADMIN_NO_STORE,
    })
  }
  return null
}

export const GET = apiHandler<{ userId: string }>(async (_request, context) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth

  const { userId } = await context.params
  const model = await getUserAssistantModelAdminView(userId)
  if (!model) throw new ApiError('NOT_FOUND', { code: 'USER_NOT_FOUND' })
  return NextResponse.json({ model }, { headers: ADMIN_NO_STORE })
})

const saveSchema = z.object({ modelKey: z.string().trim().min(1).max(191) }).strict()

export const PUT = apiHandler<{ userId: string }>(async (request, context) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth
  assertAdminSameOrigin(request)

  const limited = await rateLimitWrite(auth.session.user.id)
  if (limited) return limited

  const body = saveSchema.safeParse(await readJsonWithLimit(request, 2048, 'user model policy'))
  if (!body.success) throw new ApiError('INVALID_PARAMS')

  const { userId } = await context.params
  try {
    const model = await setUserAssistantModelPolicy({
      userId,
      modelKey: body.data.modelKey,
      actorId: auth.session.user.id,
    })
    return NextResponse.json({ model }, { headers: ADMIN_NO_STORE })
  } catch (error) {
    const response = modelErrorResponse(error)
    if (response) return response
    throw error
  }
})

export const DELETE = apiHandler<{ userId: string }>(async (request, context) => {
  const auth = await requireCommercialAdmin()
  if (isErrorResponse(auth)) return auth
  assertAdminSameOrigin(request)

  const limited = await rateLimitWrite(auth.session.user.id)
  if (limited) return limited

  const { userId } = await context.params
  try {
    const model = await clearUserAssistantModelPolicy({
      userId,
      actorId: auth.session.user.id,
    })
    return NextResponse.json({ model }, { headers: ADMIN_NO_STORE })
  } catch (error) {
    const response = modelErrorResponse(error)
    if (response) return response
    throw error
  }
})
