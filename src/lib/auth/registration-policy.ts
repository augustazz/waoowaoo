import { timingSafeEqual } from 'node:crypto'
import { editionServer } from '@/lib/edition/current/server'

/**
 * M1.0 commercial registration is invite-only. The invite is an environment
 * secret shared out-of-band, not a persisted identity: it only answers "may
 * this person create an account", never "who invited them". A future M1.1
 * invite table can replace this without changing the auth call sites.
 */
export const COMMERCIAL_REGISTRATION_INVITE_ENV = 'COMMERCIAL_REGISTRATION_INVITE_CODE'

export type RegistrationPolicy =
  | { readonly mode: 'open' }
  | { readonly mode: 'invite' }
  | { readonly mode: 'closed' }

export class RegistrationPolicyError extends Error {
  readonly code: 'REGISTRATION_CLOSED' | 'REGISTRATION_INVITE_INVALID'

  constructor(code: RegistrationPolicyError['code']) {
    super(code)
    this.name = 'RegistrationPolicyError'
    this.code = code
  }
}

export function readRegistrationInviteCode(): string | null {
  const value = process.env[COMMERCIAL_REGISTRATION_INVITE_ENV]?.trim()
  return value || null
}

export function getRegistrationPolicy(): RegistrationPolicy {
  if (editionServer.edition !== 'commercial') return { mode: 'open' }
  return readRegistrationInviteCode() ? { mode: 'invite' } : { mode: 'closed' }
}

export function getRegistrationFeatures(): {
  readonly registrationEnabled: boolean
  readonly requiresRegistrationInvite: boolean
} {
  const policy = getRegistrationPolicy()
  return {
    registrationEnabled: policy.mode !== 'closed',
    requiresRegistrationInvite: policy.mode === 'invite',
  }
}

function verifyInviteCode(candidate: unknown): boolean {
  const expected = readRegistrationInviteCode()
  if (!expected || typeof candidate !== 'string') return false
  const normalized = candidate.trim()
  if (!normalized) return false
  const actual = Buffer.from(normalized, 'utf8')
  const required = Buffer.from(expected, 'utf8')
  if (actual.length !== required.length) return false
  return timingSafeEqual(actual, required)
}

export function assertRegistrationAllowed(inviteCode: unknown): void {
  const policy = getRegistrationPolicy()
  if (policy.mode === 'open') return
  if (policy.mode === 'closed') throw new RegistrationPolicyError('REGISTRATION_CLOSED')
  if (!verifyInviteCode(inviteCode)) throw new RegistrationPolicyError('REGISTRATION_INVITE_INVALID')
}
