import { afterEach, describe, expect, it } from 'vitest'
import {
  isAdminUserId,
  readAdminUserIds,
  requireAdminUserId,
} from '@/lib/admin/admin-auth'

const original = process.env.ADMIN_USER_IDS

afterEach(() => {
  if (original === undefined) delete process.env.ADMIN_USER_IDS
  else process.env.ADMIN_USER_IDS = original
})

describe('ADMIN_USER_IDS allowlist', () => {
  it('splits, trims, drops blanks and de-duplicates ids', () => {
    process.env.ADMIN_USER_IDS = ' user-a, user-b ,,user-a,   ,user-c '
    expect(readAdminUserIds()).toEqual(['user-a', 'user-b', 'user-c'])
  })

  it('treats missing and blank configuration as no admins', () => {
    delete process.env.ADMIN_USER_IDS
    expect(readAdminUserIds()).toEqual([])
    expect(isAdminUserId('user-a')).toBe(false)

    process.env.ADMIN_USER_IDS = '  , '
    expect(readAdminUserIds()).toEqual([])
    expect(requireAdminUserId).toThrowError()
  })

  it('matches ids exactly and never grants unknown ids', () => {
    process.env.ADMIN_USER_IDS = 'user-a,user-b'
    expect(isAdminUserId('user-a')).toBe(true)
    expect(isAdminUserId('User-A')).toBe(false)
    expect(isAdminUserId('user-a ')).toBe(false)
    expect(isAdminUserId('')).toBe(false)
    expect(isAdminUserId('user-c')).toBe(false)
  })

  it('maps an unconfigured or non-listed user to FORBIDDEN, not a server error', () => {
    delete process.env.ADMIN_USER_IDS
    try {
      requireAdminUserId('user-a')
      throw new Error('expected requireAdminUserId to throw')
    } catch (error) {
      expect(error).toMatchObject({ code: 'FORBIDDEN' })
    }

    process.env.ADMIN_USER_IDS = 'user-b'
    try {
      requireAdminUserId('user-a')
      throw new Error('expected requireAdminUserId to throw')
    } catch (error) {
      expect(error).toMatchObject({ code: 'FORBIDDEN' })
    }
  })
})
