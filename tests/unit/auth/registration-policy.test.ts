import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ edition: 'commercial' }))

vi.mock('@/lib/edition/current/server', () => ({ editionServer: state }))

import {
  COMMERCIAL_REGISTRATION_INVITE_ENV,
  RegistrationPolicyError,
  assertRegistrationAllowed,
  getRegistrationFeatures,
  getRegistrationPolicy,
} from '@/lib/auth/registration-policy'

afterEach(() => {
  delete process.env[COMMERCIAL_REGISTRATION_INVITE_ENV]
  state.edition = 'commercial'
})

describe('commercial registration policy', () => {
  it('keeps self-hosted registration open regardless of invite configuration', () => {
    state.edition = 'self-hosted'
    expect(getRegistrationPolicy()).toEqual({ mode: 'open' })
    expect(getRegistrationFeatures()).toEqual({
      registrationEnabled: true,
      requiresRegistrationInvite: false,
    })
    expect(() => assertRegistrationAllowed(undefined)).not.toThrow()
  })

  it('closes commercial registration when no invite is configured', () => {
    expect(getRegistrationPolicy()).toEqual({ mode: 'closed' })
    expect(getRegistrationFeatures()).toEqual({
      registrationEnabled: false,
      requiresRegistrationInvite: false,
    })
    expect(() => assertRegistrationAllowed('anything')).toThrow(RegistrationPolicyError)
    expect(() => assertRegistrationAllowed('anything')).toThrow('REGISTRATION_CLOSED')
  })

  it('requires a matching invite when one is configured', () => {
    process.env[COMMERCIAL_REGISTRATION_INVITE_ENV] = 'invite-secret'
    expect(getRegistrationPolicy()).toEqual({ mode: 'invite' })
    expect(getRegistrationFeatures()).toEqual({
      registrationEnabled: true,
      requiresRegistrationInvite: true,
    })
    expect(() => assertRegistrationAllowed(undefined)).toThrow('REGISTRATION_INVITE_INVALID')
    expect(() => assertRegistrationAllowed('wrong')).toThrow('REGISTRATION_INVITE_INVALID')
    expect(() => assertRegistrationAllowed('invite-secret')).not.toThrow()
    expect(() => assertRegistrationAllowed('  invite-secret  ')).not.toThrow()
  })

  it('treats a blank invite as unconfigured', () => {
    process.env[COMMERCIAL_REGISTRATION_INVITE_ENV] = '   '
    expect(getRegistrationPolicy()).toEqual({ mode: 'closed' })
  })
})
