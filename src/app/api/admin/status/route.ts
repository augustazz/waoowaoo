import { NextResponse } from 'next/server'
import { apiHandler } from '@/lib/api-errors'
import { isErrorResponse, requireUserAuth } from '@/lib/api-auth'
import { isAdminUserId, readAdminUserIds } from '@/lib/admin/admin-auth'

export const dynamic = 'force-dynamic'

/**
 * UI hint only. Management routes never trust this response; they re-read the
 * allowlist on every request, so revocation is immediate even with a cached
 * profile page.
 */
export const GET = apiHandler(async () => {
  const authResult = await requireUserAuth()
  if (isErrorResponse(authResult)) return authResult

  const configured = readAdminUserIds().length > 0
  const isAdmin = configured && isAdminUserId(authResult.session.user.id)

  return NextResponse.json(
    { success: true, isAdmin, configured },
    { headers: { 'Cache-Control': 'no-store' } },
  )
})
