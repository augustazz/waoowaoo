import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { isPlatformProviderCredentialMode } from '@/lib/deployment/config'
import { getPlatformAssistantModelKey } from './catalog'
import {
  assertAssistantModelUsable,
  AssistantModelUnavailableError,
  listAssistantModelAvailability,
  resolveAssistantModelAvailability,
  type AssistantModelUnavailableReason,
} from './assistant-availability'

export interface UserAssistantModelResolution {
  readonly modelKey: string
  readonly source: 'user' | 'platform'
  /** Set when the stored user override is no longer usable. */
  readonly fallbackFrom?: string
  readonly fallbackReason?: AssistantModelUnavailableReason
}

async function resolvePlatformDefault(): Promise<string> {
  const platformKey = getPlatformAssistantModelKey()
  const availability = await resolveAssistantModelAvailability({
    modelKey: platformKey,
    requireEnabled: true,
  })
  if (!availability.usable) {
    throw new AssistantModelUnavailableError(
      availability.modelKey,
      availability.reason ?? 'MODEL_NOT_ENABLED',
    )
  }
  return availability.modelKey
}

/**
 * Resolve the Assistant model for a *new* Turn.
 *
 * Order: usable user override -> usable platform default -> explicit failure.
 * A stored override that has become unusable falls back to the platform
 * default instead of silently sampling an unavailable model. Existing Turns
 * keep their frozen `ProjectAgentTurn.assistantModelKey`.
 */
export async function resolveUserAssistantModel(userId: string): Promise<UserAssistantModelResolution> {
  const policy = await prisma.userModelPolicy.findUnique({
    where: { userId },
    select: { assistantModelKey: true },
  })

  if (policy) {
    const availability = await resolveAssistantModelAvailability({
      modelKey: policy.assistantModelKey,
      requireEnabled: true,
    })
    if (availability.usable) {
      return { modelKey: availability.modelKey, source: 'user' }
    }

    return {
      modelKey: await resolvePlatformDefault(),
      source: 'platform',
      fallbackFrom: policy.assistantModelKey,
      ...(availability.reason ? { fallbackReason: availability.reason } : {}),
    }
  }

  return { modelKey: await resolvePlatformDefault(), source: 'platform' }
}

/**
 * Why the admin model panel cannot describe an effective Assistant model.
 *
 * Runtime resolution still throws when a Turn cannot pick a model; the admin
 * view must not. A configuration problem should render as an actionable state
 * in the console instead of taking down the user profile endpoint.
 */
export type UserAssistantModelAdminUnavailableReason =
  | 'PLATFORM_CREDENTIALS_REQUIRED'
  | 'PLATFORM_DEFAULT_NOT_CONFIGURED'
  | 'PLATFORM_DEFAULT_UNAVAILABLE'

export interface UserAssistantModelAdminView {
  readonly userId: string
  /** False when the deployment uses user-supplied Provider keys. */
  readonly supported: boolean
  readonly platformDefaultModelKey: string | null
  readonly policy: {
    readonly modelKey: string
    readonly updatedBy: string
    readonly updatedAt: string
  } | null
  readonly effectiveModelKey: string | null
  readonly source: 'user' | 'platform' | 'unavailable'
  readonly fallback: boolean
  readonly fallbackReason: AssistantModelUnavailableReason | null
  readonly unavailableReason: UserAssistantModelAdminUnavailableReason | null
  readonly candidates: ReadonlyArray<{ readonly modelKey: string; readonly name: string }>
}

function readPlatformDefaultKeySafely(): string | null {
  try {
    return getPlatformAssistantModelKey()
  } catch {
    return null
  }
}

async function listCandidatesSafely(): Promise<
  ReadonlyArray<{ readonly modelKey: string; readonly name: string }>
> {
  try {
    const availability = await listAssistantModelAvailability()
    return availability
      .filter((model) => model.usable)
      .map((model) => ({ modelKey: model.modelKey, name: model.name }))
  } catch {
    // A partially configured platform model pool must not break user lookup.
    return []
  }
}

export async function getUserAssistantModelAdminView(
  userId: string,
): Promise<UserAssistantModelAdminView | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
  if (!user) return null

  const policy = await prisma.userModelPolicy.findUnique({ where: { userId } })
  const policyView = policy
    ? {
      modelKey: policy.assistantModelKey,
      updatedBy: policy.updatedBy,
      updatedAt: policy.updatedAt.toISOString(),
    }
    : null

  if (!isPlatformProviderCredentialMode()) {
    return {
      userId,
      supported: false,
      platformDefaultModelKey: null,
      policy: policyView,
      effectiveModelKey: null,
      source: 'unavailable',
      fallback: false,
      fallbackReason: null,
      unavailableReason: 'PLATFORM_CREDENTIALS_REQUIRED',
      candidates: [],
    }
  }

  const [platformDefaultModelKey, candidates] = await Promise.all([
    Promise.resolve(readPlatformDefaultKeySafely()),
    listCandidatesSafely(),
  ])

  let resolution: UserAssistantModelResolution | null = null
  let unavailableReason: UserAssistantModelAdminUnavailableReason = platformDefaultModelKey
    ? 'PLATFORM_DEFAULT_UNAVAILABLE'
    : 'PLATFORM_DEFAULT_NOT_CONFIGURED'
  try {
    resolution = await resolveUserAssistantModel(userId)
  } catch (error) {
    if (error instanceof AssistantModelUnavailableError) {
      // The override and the platform default are both unusable.
    } else if (error instanceof Error && error.message.startsWith('PLATFORM_')) {
      // Missing or malformed PLATFORM_* environment; keep the profile usable.
      unavailableReason = 'PLATFORM_DEFAULT_NOT_CONFIGURED'
    } else {
      throw error
    }
  }

  return {
    userId,
    supported: true,
    platformDefaultModelKey,
    policy: policyView,
    effectiveModelKey: resolution?.modelKey ?? null,
    source: resolution?.source ?? 'unavailable',
    fallback: resolution?.source === 'platform' && !!resolution.fallbackFrom,
    fallbackReason: resolution?.fallbackReason ?? null,
    unavailableReason: resolution ? null : unavailableReason,
    candidates,
  }
}

function assertModelPolicySupported(): void {
  if (!isPlatformProviderCredentialMode()) {
    throw new UserModelPolicyError('MODEL_POLICY_UNSUPPORTED', 409)
  }
}

export async function setUserAssistantModelPolicy(input: {
  readonly userId: string
  readonly modelKey: string
  readonly actorId: string
}): Promise<UserAssistantModelAdminView> {
  assertModelPolicySupported()
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true } })
  if (!user) throw new UserModelPolicyError('USER_NOT_FOUND', 404)

  const availability = await assertAssistantModelUsable({ modelKey: input.modelKey })

  await prisma.$transaction(async (tx) => {
    const before = await tx.userModelPolicy.findUnique({
      where: { userId: input.userId },
      select: { assistantModelKey: true },
    })
    await tx.userModelPolicy.upsert({
      where: { userId: input.userId },
      create: {
        userId: input.userId,
        assistantModelKey: availability.modelKey,
        updatedBy: input.actorId,
      },
      update: {
        assistantModelKey: availability.modelKey,
        updatedBy: input.actorId,
      },
    })
    await tx.adminAuditLog.create({
      data: {
        actorId: input.actorId,
        action: 'user.model.update',
        targetType: 'User',
        targetId: input.userId,
        detail: {
          before: before?.assistantModelKey ?? null,
          after: availability.modelKey,
        } satisfies Prisma.InputJsonObject,
      },
    })
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })

  const view = await getUserAssistantModelAdminView(input.userId)
  if (!view) throw new UserModelPolicyError('USER_NOT_FOUND', 404)
  return view
}

export async function clearUserAssistantModelPolicy(input: {
  readonly userId: string
  readonly actorId: string
}): Promise<UserAssistantModelAdminView> {
  assertModelPolicySupported()
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true } })
  if (!user) throw new UserModelPolicyError('USER_NOT_FOUND', 404)

  await prisma.$transaction(async (tx) => {
    const before = await tx.userModelPolicy.findUnique({
      where: { userId: input.userId },
      select: { assistantModelKey: true },
    })
    if (!before) return
    await tx.userModelPolicy.delete({ where: { userId: input.userId } })
    await tx.adminAuditLog.create({
      data: {
        actorId: input.actorId,
        action: 'user.model.reset',
        targetType: 'User',
        targetId: input.userId,
        detail: { before: before.assistantModelKey, after: null } satisfies Prisma.InputJsonObject,
      },
    })
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })

  const view = await getUserAssistantModelAdminView(input.userId)
  if (!view) throw new UserModelPolicyError('USER_NOT_FOUND', 404)
  return view
}

export class UserModelPolicyError extends Error {
  readonly code: 'USER_NOT_FOUND' | 'MODEL_POLICY_UNSUPPORTED'
  readonly status: number

  constructor(code: UserModelPolicyError['code'], status: number) {
    super(code)
    this.name = 'UserModelPolicyError'
    this.code = code
    this.status = status
  }
}
