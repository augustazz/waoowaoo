import type { EditionRouteHandlersContract } from '@/lib/edition/contracts/routes'
import { editionRouteHandlers as selfHosted } from '@/editions/self-hosted/routes'
import * as commerce from '@/lib/commerce/routes'

export const editionRouteHandlers = {
  ...selfHosted,
  walletRedeemPost: commerce.walletRedeemPost,
  paymentsOrderPost: commerce.paymentsOrderPost,
  paymentsOrderGet: commerce.paymentsOrderGet,
  paymentsWechatWebhookPost: commerce.paymentsWechatWebhookPost,
  paymentsRechargeConfigGet: commerce.paymentsRechargeConfigGet,
  userBalanceGet: commerce.userBalanceGet,
  userTransactionsGet: commerce.userTransactionsGet,
  userCostsGet: commerce.userCostsGet,
  userCostDetailsGet: commerce.userCostDetailsGet,
} satisfies EditionRouteHandlersContract
