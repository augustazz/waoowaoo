'use client'

import { useTranslations } from 'next-intl'
import { Link } from '@/i18n/navigation'
import { isCnyLedger } from '@/lib/billing/display'
import type { UserErrorAction } from '@/lib/errors/projection'

export function UserErrorActionLink({
  action,
  className,
}: {
  readonly action: UserErrorAction
  readonly className?: string
}) {
  const t = useTranslations('errors.actions')
  // Commercial users cannot configure platform model credentials, so the
  // provider-settings action has no reachable destination there.
  if (action === 'open_provider_settings') {
    if (isCnyLedger()) return null
    return (
      <Link
        href={{ pathname: '/profile', query: { section: 'apiConfig' } }}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
      >
        {t('open_provider_settings')}
      </Link>
    )
  }
  if (action !== 'recharge') return null

  return (
    <Link
      href={isCnyLedger()
        ? { pathname: '/profile', query: { section: 'wallet' } }
        : '/pricing'}
      className={className}
    >
      {t('recharge')}
    </Link>
  )
}
