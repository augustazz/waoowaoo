import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  platformMode: vi.fn(() => true),
  userFindUnique: vi.fn(),
  policyFindUnique: vi.fn(),
  policyUpsert: vi.fn(),
  policyDelete: vi.fn(),
  auditCreate: vi.fn(),
  transaction: vi.fn(),
  platformKey: vi.fn(),
  availability: vi.fn(),
  listAvailability: vi.fn(),
}))

vi.mock('@/lib/deployment/config', () => ({
  isPlatformProviderCredentialMode: mocks.platformMode,
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    userModelPolicy: {
      findUnique: mocks.policyFindUnique,
      upsert: mocks.policyUpsert,
      delete: mocks.policyDelete,
    },
    adminAuditLog: { create: mocks.auditCreate },
    $transaction: mocks.transaction,
  },
}))

vi.mock('@/lib/platform-models/catalog', () => ({
  getPlatformAssistantModelKey: mocks.platformKey,
}))

vi.mock('@/lib/platform-models/assistant-availability', () => ({
  resolveAssistantModelAvailability: mocks.availability,
  listAssistantModelAvailability: mocks.listAvailability,
  assertAssistantModelUsable: vi.fn(),
  AssistantModelUnavailableError: class AssistantModelUnavailableError extends Error {
    readonly reason: string
    constructor(modelKey: string, reason: string) {
      super(`${modelKey}:${reason}`)
      this.name = 'AssistantModelUnavailableError'
      this.reason = reason
    }
  },
}))

import {
  clearUserAssistantModelPolicy,
  getUserAssistantModelAdminView,
  setUserAssistantModelPolicy,
} from '@/lib/platform-models/user-model-policy'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.platformMode.mockReturnValue(true)
  mocks.userFindUnique.mockResolvedValue({ id: 'user-1' })
  mocks.policyFindUnique.mockResolvedValue(null)
  mocks.listAvailability.mockResolvedValue([])
  mocks.platformKey.mockReturnValue('platform::default')
  mocks.transaction.mockImplementation(
    async (callback: (tx: unknown) => Promise<unknown>) => await callback({
      userModelPolicy: {
        findUnique: mocks.policyFindUnique,
        upsert: mocks.policyUpsert,
        delete: mocks.policyDelete,
      },
      adminAuditLog: { create: mocks.auditCreate },
    }),
  )
})

describe('getUserAssistantModelAdminView deployment states', () => {
  it('does not resolve platform models when the deployment uses user keys', async () => {
    mocks.platformMode.mockReturnValue(false)

    const view = await getUserAssistantModelAdminView('user-1')

    expect(view).toMatchObject({
      supported: false,
      source: 'unavailable',
      effectiveModelKey: null,
      platformDefaultModelKey: null,
      unavailableReason: 'PLATFORM_CREDENTIALS_REQUIRED',
      candidates: [],
    })
    expect(mocks.availability).not.toHaveBeenCalled()
    expect(mocks.platformKey).not.toHaveBeenCalled()
  })

  it('keeps the user profile readable when PLATFORM_* configuration is missing', async () => {
    mocks.platformKey.mockImplementation(() => {
      throw new Error('PLATFORM_DEFAULT_MODEL_ENV_MISSING: PLATFORM_DEFAULT_ASSISTANT_MODEL')
    })
    mocks.listAvailability.mockRejectedValue(
      new Error('PLATFORM_ENABLED_MODELS_MISSING: PLATFORM_ENABLED_LLM_MODELS'),
    )

    const view = await getUserAssistantModelAdminView('user-1')

    expect(view).toMatchObject({
      supported: true,
      source: 'unavailable',
      effectiveModelKey: null,
      platformDefaultModelKey: null,
      unavailableReason: 'PLATFORM_DEFAULT_NOT_CONFIGURED',
      candidates: [],
    })
  })

  it('reports an unusable platform default instead of throwing', async () => {
    mocks.availability.mockResolvedValue({
      modelKey: 'platform::default',
      name: 'default',
      usable: false,
      reason: 'PROVIDER_CREDENTIALS_UNAVAILABLE',
    })

    const view = await getUserAssistantModelAdminView('user-1')

    expect(view).toMatchObject({
      supported: true,
      effectiveModelKey: null,
      platformDefaultModelKey: 'platform::default',
      unavailableReason: 'PLATFORM_DEFAULT_UNAVAILABLE',
    })
  })

  it('preserves a stored override while reporting an unavailable platform default', async () => {
    mocks.policyFindUnique.mockResolvedValue({
      assistantModelKey: 'provider::removed',
      updatedBy: 'admin-1',
      updatedAt: new Date('2026-11-16T00:00:00.000Z'),
    })
    mocks.availability.mockResolvedValue({
      modelKey: 'provider::removed',
      name: 'removed',
      usable: false,
      reason: 'MODEL_NOT_ENABLED',
    })

    const view = await getUserAssistantModelAdminView('user-1')

    expect(view).toMatchObject({
      supported: true,
      effectiveModelKey: null,
      policy: { modelKey: 'provider::removed', updatedBy: 'admin-1' },
      fallback: false,
      unavailableReason: 'PLATFORM_DEFAULT_UNAVAILABLE',
    })
  })
})

describe('model policy writes in user-key deployments', () => {
  it('rejects set without touching the database', async () => {
    mocks.platformMode.mockReturnValue(false)

    await expect(setUserAssistantModelPolicy({
      userId: 'user-1',
      modelKey: 'provider::chosen',
      actorId: 'admin-1',
    })).rejects.toMatchObject({
      code: 'MODEL_POLICY_UNSUPPORTED',
      status: 409,
    })
    expect(mocks.userFindUnique).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('rejects clear without touching the database', async () => {
    mocks.platformMode.mockReturnValue(false)

    await expect(clearUserAssistantModelPolicy({
      userId: 'user-1',
      actorId: 'admin-1',
    })).rejects.toMatchObject({
      code: 'MODEL_POLICY_UNSUPPORTED',
      status: 409,
    })
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})
