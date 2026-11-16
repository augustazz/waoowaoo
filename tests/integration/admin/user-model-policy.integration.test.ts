import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '../../helpers/prisma'

const availability = vi.hoisted(() => ({
  resolve: vi.fn(),
  list: vi.fn(),
}))

vi.mock('@/lib/platform-models/catalog', () => ({
  getPlatformAssistantModelKey: () => 'platform::default',
}))

vi.mock('@/lib/platform-models/assistant-availability', () => ({
  resolveAssistantModelAvailability: availability.resolve,
  listAssistantModelAvailability: availability.list,
  assertAssistantModelUsable: async ({ modelKey }: { modelKey: string }) => {
    const result = await availability.resolve({ modelKey, requireEnabled: true })
    if (!result.usable) {
      throw Object.assign(new Error('ASSISTANT_MODEL_UNAVAILABLE'), {
        name: 'AssistantModelUnavailableError',
        reason: result.reason,
      })
    }
    return result
  },
  AssistantModelUnavailableError: class AssistantModelUnavailableError extends Error {
    readonly reason: string
    constructor(modelKey: string, reason: string) {
      super(modelKey)
      this.name = 'AssistantModelUnavailableError'
      this.reason = reason
    }
  },
}))

import {
  clearUserAssistantModelPolicy,
  getUserAssistantModelAdminView,
  resolveUserAssistantModel,
  setUserAssistantModelPolicy,
} from '@/lib/platform-models/user-model-policy'

const prefix = `policy_${randomUUID().replaceAll('-', '').slice(0, 12)}`
const userId = `${prefix}_user`
const actorId = `${prefix}_actor`

function available(modelKey: string) {
  return { modelKey, name: modelKey, usable: true }
}

function unavailable(modelKey: string, reason: string) {
  return { modelKey, name: modelKey, usable: false, reason }
}

beforeAll(async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) {
    throw new Error('Admin model policy tests require an isolated test database')
  }
  await prisma.$connect()
  await prisma.user.create({ data: { id: userId, name: userId } })
})

beforeEach(async () => {
  await prisma.userModelPolicy.deleteMany({ where: { userId } })
  await prisma.adminAuditLog.deleteMany({ where: { actorId } })
  availability.resolve.mockReset()
  availability.list.mockReset()
  availability.list.mockResolvedValue([available('platform::default'), available('provider::chosen')])
})

afterAll(async () => {
  await prisma.userModelPolicy.deleteMany({ where: { userId } })
  await prisma.adminAuditLog.deleteMany({ where: { actorId } })
  await prisma.user.deleteMany({ where: { id: userId } })
  await prisma.$disconnect()
})

describe('commercial user Assistant model policy', () => {
  it('saves, audits and clears an override', async () => {
    availability.resolve.mockImplementation(async ({ modelKey }: { modelKey: string }) => available(modelKey))

    const saved = await setUserAssistantModelPolicy({
      userId,
      modelKey: 'provider::chosen',
      actorId,
    })
    expect(saved.policy?.modelKey).toBe('provider::chosen')
    expect(saved.effectiveModelKey).toBe('provider::chosen')
    expect(saved.source).toBe('user')

    const audit = await prisma.adminAuditLog.findFirst({
      where: { actorId, action: 'user.model.update' },
      orderBy: { createdAt: 'desc' },
    })
    expect(audit?.targetId).toBe(userId)
    expect(audit?.detail).toMatchObject({ before: null, after: 'provider::chosen' })

    const view = await getUserAssistantModelAdminView(userId)
    expect(view?.candidates.map((candidate) => candidate.modelKey)).toEqual([
      'platform::default',
      'provider::chosen',
    ])

    const cleared = await clearUserAssistantModelPolicy({ userId, actorId })
    expect(cleared.policy).toBeNull()
    expect(cleared.effectiveModelKey).toBe('platform::default')
    expect(cleared.source).toBe('platform')

    const resetAudit = await prisma.adminAuditLog.findFirst({
      where: { actorId, action: 'user.model.reset' },
      orderBy: { createdAt: 'desc' },
    })
    expect(resetAudit?.detail).toMatchObject({ before: 'provider::chosen', after: null })
  })

  it('rejects an unusable model at save time', async () => {
    availability.resolve.mockResolvedValue(unavailable('provider::broken', 'PROVIDER_CREDENTIALS_UNAVAILABLE'))
    await expect(setUserAssistantModelPolicy({
      userId,
      modelKey: 'provider::broken',
      actorId,
    })).rejects.toMatchObject({ reason: 'PROVIDER_CREDENTIALS_UNAVAILABLE' })
    expect(await prisma.userModelPolicy.count({ where: { userId } })).toBe(0)
  })

  it('keeps a running Turn safe by resolving the fallback for new Turns only', async () => {
    await prisma.userModelPolicy.upsert({
      where: { userId },
      create: { userId, assistantModelKey: 'provider::removed', updatedBy: actorId },
      update: { assistantModelKey: 'provider::removed', updatedBy: actorId },
    })

    availability.resolve.mockImplementation(async ({ modelKey }: { modelKey: string }) =>
      modelKey === 'provider::removed'
        ? unavailable(modelKey, 'MODEL_NOT_ENABLED')
        : available(modelKey))

    await expect(resolveUserAssistantModel(userId)).resolves.toEqual({
      modelKey: 'platform::default',
      source: 'platform',
      fallbackFrom: 'provider::removed',
      fallbackReason: 'MODEL_NOT_ENABLED',
    })

    const view = await getUserAssistantModelAdminView(userId)
    expect(view).toMatchObject({
      effectiveModelKey: 'platform::default',
      fallback: true,
      fallbackReason: 'MODEL_NOT_ENABLED',
    })
  })
})
