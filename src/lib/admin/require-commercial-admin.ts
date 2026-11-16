import { NextResponse, type NextRequest } from 'next/server'
import { ApiError } from '@/lib/api-errors'
import type { AuthSession } from '@/lib/api-auth'
import { compiledDeploymentEdition } from '@/lib/edition/current/manifest'
import { requireAdminSession } from './require-admin'

/** The admin console is a commercial-only product surface. Self-hosted keeps
 *  its existing system-settings routes but never exposes operator management. */
export function assertCommercialAdminSurface(): void {
  if (compiledDeploymentEdition !== 'commercial') {
    throw new ApiError('FORBIDDEN', { code: 'ADMIN_COMMERCIAL_ONLY' })
  }
}

/** Admin writes share one origin check; auth alone is not CSRF protection. */
export function assertAdminSameOrigin(request: NextRequest): void {
  let expected: string
  try {
    expected = new URL(process.env.NEXTAUTH_URL || '').origin
  } catch {
    throw new ApiError('INTERNAL_ERROR', { code: 'SITE_ORIGIN_REQUIRED' })
  }
  if (request.headers.get('origin') !== expected) {
    throw new ApiError('FORBIDDEN', { code: 'ORIGIN_FORBIDDEN' })
  }
}

export const ADMIN_NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function requireCommercialAdmin(): Promise<
  { readonly session: AuthSession } | NextResponse
> {
  assertCommercialAdminSurface()
  return await requireAdminSession()
}
