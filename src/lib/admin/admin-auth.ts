import { ApiError } from '@/lib/api-errors'

/**
 * M1.0 operator identity: a comma-separated allowlist of existing user ids.
 *
 * The list is read on every call so that adding or removing an id takes effect
 * on the next admin request, without a restart or a new session. Blank entries
 * and duplicates are ignored; unknown ids simply never match a real user.
 */
export function readAdminUserIds(value: string | undefined = process.env.ADMIN_USER_IDS): string[] {
  if (!value) return []
  return Array.from(new Set(
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  ))
}

export function isAdminUserId(userId: string): boolean {
  if (!userId) return false
  return readAdminUserIds().includes(userId)
}

export function requireAdminUserId(userId: string): void {
  // An empty allowlist closes the admin surface. This is a configuration state,
  // not a server fault, so it must map to 403 instead of 500.
  if (!isAdminUserId(userId)) {
    throw new ApiError('FORBIDDEN', {
      code: 'ADMIN_USER_REQUIRED',
    })
  }
}
