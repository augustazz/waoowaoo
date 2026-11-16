import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '../../helpers/prisma'
import { authorizePasswordIdentity } from '@/lib/auth/password-auth'
import { COMMERCIAL_REGISTRATION_INVITE_ENV } from '@/lib/auth/registration-policy'

const prefix = `invite_${randomUUID().replaceAll('-', '').slice(0, 12)}`
const names: string[] = []
const INVITE = 'invite-secret-value'

function name(suffix: string): string {
  const value = `${prefix}_${suffix}`
  names.push(value)
  return value
}

beforeAll(async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) {
    throw new Error('Invite registration tests require an isolated test database')
  }
  await prisma.$connect()
})

afterEach(() => {
  delete process.env[COMMERCIAL_REGISTRATION_INVITE_ENV]
})

afterAll(async () => {
  await prisma.user.deleteMany({ where: { name: { in: names } } })
  await prisma.$disconnect()
})

describe('commercial invite-only registration', () => {
  it('closes registration when no invite is configured', async () => {
    const username = name('closed')
    const user = await authorizePasswordIdentity({
      identity: username,
      password: 'correct-horse-battery',
      mode: 'register',
    })
    expect(user).toBeNull()
    expect(await prisma.user.count({ where: { name: username } })).toBe(0)
  })

  it('rejects a missing or wrong invite without creating a user', async () => {
    process.env[COMMERCIAL_REGISTRATION_INVITE_ENV] = INVITE
    const username = name('wrong')
    await expect(authorizePasswordIdentity({
      identity: username,
      password: 'correct-horse-battery',
      mode: 'register',
    })).resolves.toBeNull()
    await expect(authorizePasswordIdentity({
      identity: username,
      password: 'correct-horse-battery',
      mode: 'register',
      inviteCode: 'not-the-invite',
    })).resolves.toBeNull()
    expect(await prisma.user.count({ where: { name: username } })).toBe(0)
  })

  it('registers with the configured invite and leaves a balance row', async () => {
    process.env[COMMERCIAL_REGISTRATION_INVITE_ENV] = INVITE
    const username = name('ok')
    const user = await authorizePasswordIdentity({
      identity: username,
      password: 'correct-horse-battery',
      mode: 'register',
      inviteCode: ` ${INVITE} `,
    })
    expect(user?.name).toBe(username)
    expect(await prisma.userBalance.count({ where: { userId: user?.id } })).toBe(1)
  })
})
