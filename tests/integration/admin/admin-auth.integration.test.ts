import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '../../helpers/prisma'

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; name?: string | null; email?: string | null } },
}))

vi.mock('next-auth/next', () => ({
  getServerSession: async () => mocks.session,
}))

import { GET as adminStatusGet } from '@/app/api/admin/status/route'
import { requireAdminSession } from '@/lib/admin/require-admin'

const prefix = `admin_${randomUUID().replaceAll('-', '').slice(0, 12)}`
const ids: string[] = []
const original = process.env.ADMIN_USER_IDS

function createUserId(suffix: string): string {
  return `${prefix}_${suffix}`
}

function request(): NextRequest {
  return new NextRequest('http://localhost/api/admin/status')
}

async function callStatus(): Promise<Response> {
  return await adminStatusGet(request(), { params: Promise.resolve({}) })
}

beforeAll(async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) {
    throw new Error('Admin auth tests require an isolated test database')
  }
  await prisma.$connect()
  for (const suffix of ['admin', 'other']) {
    const id = createUserId(suffix)
    ids.push(id)
    await prisma.user.create({ data: { id, name: id } })
  }
})

afterEach(() => {
  mocks.session = null
  if (original === undefined) delete process.env.ADMIN_USER_IDS
  else process.env.ADMIN_USER_IDS = original
})

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
  await prisma.$disconnect()
})

describe('admin allowlist authorization', () => {
  it('returns 401 when there is no session', async () => {
    process.env.ADMIN_USER_IDS = ids[0]
    const response = await callStatus()
    expect(response.status).toBe(401)
  })

  it('reports isAdmin=false for a signed-in user outside the allowlist', async () => {
    process.env.ADMIN_USER_IDS = ids[0]
    mocks.session = { user: { id: ids[1] } }
    const response = await callStatus()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ isAdmin: false, configured: true })
  })

  it('reports isAdmin=false when the allowlist is not configured', async () => {
    delete process.env.ADMIN_USER_IDS
    mocks.session = { user: { id: ids[0] } }
    const response = await callStatus()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ isAdmin: false, configured: false })
  })

  it('authorizes a listed existing user', async () => {
    process.env.ADMIN_USER_IDS = ids.join(',')
    mocks.session = { user: { id: ids[0] } }
    const response = await callStatus()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ isAdmin: true, configured: true })
  })

  it('revokes and restores access on the next request without a new session', async () => {
    mocks.session = { user: { id: ids[0] } }
    process.env.ADMIN_USER_IDS = ids[0]
    expect(await (await callStatus()).json()).toMatchObject({ isAdmin: true })

    process.env.ADMIN_USER_IDS = ids[1]
    expect(await (await callStatus()).json()).toMatchObject({ isAdmin: false })
    await expect(requireAdminSession()).rejects.toMatchObject({ code: 'FORBIDDEN' })

    process.env.ADMIN_USER_IDS = `${ids[1]}, ${ids[0]}`
    expect(await (await callStatus()).json()).toMatchObject({ isAdmin: true })
  })

  it('exposes the same decision through requireAdminSession', async () => {
    mocks.session = { user: { id: ids[0] } }
    process.env.ADMIN_USER_IDS = ids[1]
    await expect(requireAdminSession()).rejects.toMatchObject({ code: 'FORBIDDEN' })

    process.env.ADMIN_USER_IDS = ids[0]
    const allowed = await requireAdminSession()
    expect(allowed).toMatchObject({ session: { user: { id: ids[0] } } })
  })
})
