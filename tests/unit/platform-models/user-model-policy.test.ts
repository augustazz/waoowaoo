import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  platformKey: vi.fn(),
  availability: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { userModelPolicy: { findUnique: mocks.findUnique } },
}))

vi.mock('@/lib/platform-models/catalog', () => ({
  getPlatformAssistantModelKey: mocks.platformKey,
}))

vi.mock('@/lib/platform-models/assistant-availability', () => ({
  resolveAssistantModelAvailability: mocks.availability,
  assertAssistantModelUsable: vi.fn(),
  listAssistantModelAvailability: vi.fn(),
  AssistantModelUnavailableError: class AssistantModelUnavailableError extends Error {
    readonly reason: string
    constructor(modelKey: string, reason: string) {
      super(`${modelKey}:${reason}`)
      this.reason = reason
    }
  },
}))

import { resolveUserAssistantModel } from '@/lib/platform-models/user-model-policy'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.platformKey.mockReturnValue('platform::default')
  mocks.findUnique.mockResolvedValue(null)
})

describe('resolveUserAssistantModel', () => {
  it('uses the platform default when the user has no override', async () => {
    mocks.availability.mockResolvedValue({ modelKey: 'platform::default', name: 'default', usable: true })
    await expect(resolveUserAssistantModel('user-1')).resolves.toEqual({
      modelKey: 'platform::default',
      source: 'platform',
    })
  })

  it('uses a usable user override', async () => {
    mocks.findUnique.mockResolvedValue({ assistantModelKey: 'provider::chosen' })
    mocks.availability.mockResolvedValue({ modelKey: 'provider::chosen', name: 'chosen', usable: true })
    await expect(resolveUserAssistantModel('user-1')).resolves.toEqual({
      modelKey: 'provider::chosen',
      source: 'user',
    })
  })

  it('falls back to the platform default when the override becomes unusable', async () => {
    mocks.findUnique.mockResolvedValue({ assistantModelKey: 'provider::removed' })
    mocks.availability.mockImplementation(async ({ modelKey }: { modelKey: string }) =>
      modelKey === 'provider::removed'
        ? { modelKey, name: 'removed', usable: false, reason: 'MODEL_NOT_ENABLED' }
        : { modelKey, name: 'default', usable: true })
    await expect(resolveUserAssistantModel('user-1')).resolves.toEqual({
      modelKey: 'platform::default',
      source: 'platform',
      fallbackFrom: 'provider::removed',
      fallbackReason: 'MODEL_NOT_ENABLED',
    })
  })

  it('fails explicitly when neither the override nor the platform default is usable', async () => {
    mocks.findUnique.mockResolvedValue({ assistantModelKey: 'provider::removed' })
    mocks.availability.mockResolvedValue({
      modelKey: 'provider::removed',
      name: 'removed',
      usable: false,
      reason: 'PROVIDER_CREDENTIALS_UNAVAILABLE',
    })
    await expect(resolveUserAssistantModel('user-1')).rejects.toMatchObject({
      reason: 'PROVIDER_CREDENTIALS_UNAVAILABLE',
    })
  })
})
