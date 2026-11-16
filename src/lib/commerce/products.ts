import { CommerceError } from './errors'

export const rechargeProducts = Object.freeze([10, 50, 100].map((yuan) => Object.freeze({
  id: `recharge-cny-${yuan}`,
  version: 'v1',
  amountFen: yuan * 100,
  currency: 'CNY' as const,
  description: `${yuan}元余额充值`,
})))

export function requireRechargeProduct(id: string) {
  const product = rechargeProducts.find((item) => item.id === id)
  if (!product) throw new CommerceError('PRODUCT_NOT_FOUND', 400)
  return product
}
