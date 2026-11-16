import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '../../helpers/prisma'

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; name?: string | null } },
}))

vi.mock('next-auth/next', () => ({
  getServerSession: async () => mocks.session,
}))

import { GET as listBatches, POST as issueBatch } from '@/app/api/admin/redemption/batches/route'
import { DELETE as disableBatch, GET as getBatch } from '@/app/api/admin/redemption/batches/[batchId]/route'
import { GET as listUsers } from '@/app/api/admin/users/route'
import { GET as listAuditLogs } from '@/app/api/admin/audit-logs/route'

const prefix = `adminapi_${randomUUID().replaceAll('-', '').slice(0, 12)}`
const adminId = `${prefix}_admin`
const memberName = `${prefix}_member`
const originalAdminIds = process.env.ADMIN_USER_IDS
const originalOrigin = process.env.NEXTAUTH_URL
let memberId = ''
let batchId = ''

const params = (batchId: string) => ({ params: Promise.resolve({ batchId }) })

function adminRequest(path: string, init?: ConstructorParameters<typeof NextRequest>[1]): NextRequest {
  return new NextRequest(`http://localhost${path}`, init)
}

function jsonPost(path: string, body: unknown, idempotencyKey: string): NextRequest {
  return adminRequest(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL || '').pathname)) {
    throw new Error('Admin API tests require an isolated test database')
  }
  process.env.NEXTAUTH_URL = 'http://localhost:3000'
  await prisma.$connect()
  await prisma.user.create({ data: { id: adminId, name: adminId } })
  const member = await prisma.user.create({ data: { name: memberName } })
  memberId = member.id
})

afterEach(() => {
  process.env.ADMIN_USER_IDS = adminId
  mocks.session = { user: { id: adminId } }
})

afterAll(async () => {
  if (batchId) {
    await prisma.walletRedemptionCode.deleteMany({ where: { batchId } })
    await prisma.walletRedemptionBatch.deleteMany({ where: { id: batchId } })
  }
  await prisma.adminAuditLog.deleteMany({ where: { actorId: adminId } })
  await prisma.user.deleteMany({ where: { id: { in: [adminId, memberId] } } })
  if (originalAdminIds === undefined) delete process.env.ADMIN_USER_IDS
  else process.env.ADMIN_USER_IDS = originalAdminIds
  if (originalOrigin === undefined) delete process.env.NEXTAUTH_URL
  else process.env.NEXTAUTH_URL = originalOrigin
  await prisma.$disconnect()
})

describe('admin redemption and user APIs', () => {
  it('issues a batch once, never re-exposes raw codes on replay, and disables it', async () => {
    process.env.ADMIN_USER_IDS = adminId
    mocks.session = { user: { id: adminId } }

    const key = `admin-api-${randomUUID()}`
    const created = await issueBatch(jsonPost('/api/admin/redemption/batches', {
      amountFen: 500,
      count: 2,
    }, key), { params: Promise.resolve({}) })
    expect(created.status).toBe(201)
    const createdBody = await created.json() as {
      batch: { id: string; status: string; codeCount: number }
      codes: string[] | null
      replayed: boolean
    }
    expect(createdBody.codes).toHaveLength(2)
    expect(createdBody.replayed).toBe(false)
    expect(createdBody.batch.status).toBe('active')
    batchId = createdBody.batch.id

    const replay = await issueBatch(jsonPost('/api/admin/redemption/batches', {
      amountFen: 500,
      count: 2,
    }, key), { params: Promise.resolve({}) })
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ codes: null, replayed: true })

    const list = await listBatches(adminRequest('/api/admin/redemption/batches?pageSize=50'), {
      params: Promise.resolve({}),
    })
    expect(list.status).toBe(200)
    expect((await list.json() as { batches: Array<{ id: string }> }).batches)
      .toContainEqual(expect.objectContaining({ id: batchId }))

    const detail = await getBatch(adminRequest(`/api/admin/redemption/batches/${batchId}`), params(batchId))
    expect(detail.status).toBe(200)
    const detailBody = await detail.json() as { batch: { status: string }; codes: Array<{ status: string }> }
    expect(detailBody.batch.status).toBe('active')
    expect(detailBody.codes).toHaveLength(2)
    expect(detailBody.codes.every((code) => code.status === 'active')).toBe(true)

    const disabled = await disableBatch(adminRequest(`/api/admin/redemption/batches/${batchId}`, {
      method: 'DELETE',
      headers: { Origin: 'http://localhost:3000' },
    }), params(batchId))
    expect(disabled.status).toBe(200)
    expect(await disabled.json()).toMatchObject({ changed: true, disabledCodeCount: 2 })

    const after = await getBatch(adminRequest(`/api/admin/redemption/batches/${batchId}`), params(batchId))
    expect((await after.json() as { batch: { status: string } }).batch.status).toBe('disabled')

    const audit = await listAuditLogs(adminRequest('/api/admin/audit-logs'), { params: Promise.resolve({}) })
    expect(audit.status).toBe(200)
    const auditBody = await audit.json() as { logs: Array<{ action: string }> }
    expect(auditBody.logs.map((log) => log.action)).toEqual(expect.arrayContaining([
      'redemption.batch.create',
      'redemption.batch.disable',
    ]))
  })

  it('finds users by name without exposing password material', async () => {
    process.env.ADMIN_USER_IDS = adminId
    mocks.session = { user: { id: adminId } }

    const response = await listUsers(
      adminRequest(`/api/admin/users?query=${encodeURIComponent(memberName)}`),
      { params: Promise.resolve({}) },
    )
    expect(response.status).toBe(200)
    const body = await response.json() as { users: Array<Record<string, unknown>> }
    expect(body.users).toHaveLength(1)
    expect(body.users[0]).toMatchObject({ name: memberName })
    expect(body.users[0]).not.toHaveProperty('password')
  })

  it('rejects a signed-in non-admin before any business work', async () => {
    process.env.ADMIN_USER_IDS = adminId
    mocks.session = { user: { id: memberId } }
    const response = await listUsers(adminRequest('/api/admin/users'), { params: Promise.resolve({}) })
    expect(response.status).toBe(403)
  })
})
