import type { EditionServerContract } from '@/lib/edition/contracts/server'
import { editionServer as selfHosted } from '@/editions/self-hosted/server'
import { paymentsEnabled } from '@/lib/commerce/payments/wechat'
import { isDemoPayment } from '@/lib/commerce/payments/provider'
import { getRegistrationFeatures } from '@/lib/auth/registration-policy'

const demo = isDemoPayment()

export const editionServer = {
  ...selfHosted,
  edition: 'commercial',
  providerCredentials: { defaultMode: demo ? 'user-key' : 'platform-key' },
  projectConfiguration: { userManagedModels: demo },
  auth: { secureCookiesInProduction: true },
  billing: { ...selfHosted.billing, mustEnforce: !demo, realtimeLlmSettlement: !demo },
  codexRuntime: { requireDockerInProduction: true },
  getDeploymentFeatures(config) {
    if (!demo && config.providerCredentialMode !== 'platform-key') throw new Error('COMMERCIAL_REQUIRES_PLATFORM_KEYS')
    return {
      ...selfHosted.getDeploymentFeatures(config),
      ...getRegistrationFeatures(),
      showApiConfig: demo && config.providerCredentialMode === 'user-key',
      showBilling: true,
      showRecharge: paymentsEnabled(),
    }
  },
} satisfies EditionServerContract
