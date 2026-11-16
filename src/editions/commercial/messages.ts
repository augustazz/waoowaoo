import type { EditionMessagesContract } from '@/lib/edition/contracts/messages'

const zh = {
  transactionAmount: '金额（元）', transactionBalance: '余额（元）',
  wallet: '钱包', walletHint: '管理余额、充值、兑换与账户流水。',
  accountTitle: '账户信息', overviewHint: '充值、兑换码和账户流水已集中到钱包。', openWallet: '前往钱包',
  redeem: '兑换码充值',
  redeemCode: '兑换码', redeemSubmit: '立即兑换', redeeming: '正在兑换…',
  redeemSuccess: '兑换成功，已入账 {amount}。', redeemAlready: '此兑换码已为你的账户入账 {amount}，请查看流水。',
  redeemInvalid: '兑换码无效，请检查后重试。', redeemUsed: '此兑换码已被使用。',
  redeemExpired: '此兑换码已过期。', redeemDisabled: '此兑换码已停用。',
  redeemRateLimited: '操作过于频繁，请稍后再试。', redeemFailed: '兑换暂未完成，可使用同一兑换码重试，金额不会重复入账。',

  demoNotice: '模拟支付预览：仅演示付款前流程，不会扣款，也不会增加余额。',
  demoScan: '演示二维码（非微信付款码）', demoPending: '订单已创建，等待付款；模拟模式停留在此步骤。',
  demoReset: '重新选择金额',
  recharge: '充值', buy: '充值 {amount}',
  paymentMethod: '付款方式', wechatPay: '微信支付', confirmRecharge: '确认充值',
  scan: '请使用微信扫描二维码付款', pending: '等待付款确认，到账后可刷新余额。',
  paid: '付款已确认，金额已入账。', expired: '付款码已到期，正在核实付款状态，请勿重复付款。', closed: '订单已关闭，可重新充值。',
  failed: '操作暂未完成，请稍后重试。付款状态会自动核实，请勿重复付款。',
  creating: '正在创建订单…', order: '订单号', refresh: '刷新余额',
  empty: '暂无流水', balance: '可用余额', frozen: '冻结金额', spent: '累计消费',
  debt: '存在待清偿费用，充值后将优先清偿。', close: '收起付款码',
}
const en = {
  transactionAmount: 'Amount (CNY)', transactionBalance: 'Balance (CNY)',
  wallet: 'Wallet', walletHint: 'Manage balance, recharges, redemption and transactions.',
  accountTitle: 'Account information', overviewHint: 'Recharges, redemption codes and transactions are available in your wallet.', openWallet: 'Open wallet',
  redeem: 'Redeem code',
  redeemCode: 'Redemption code', redeemSubmit: 'Redeem now', redeeming: 'Redeeming…',
  redeemSuccess: 'Redeemed successfully. {amount} added to your balance.', redeemAlready: 'This code already added {amount} to your account. Check your transactions.',
  redeemInvalid: 'Invalid code. Please check and try again.', redeemUsed: 'This code has already been used.',
  redeemExpired: 'This code has expired.', redeemDisabled: 'This code has been disabled.',
  redeemRateLimited: 'Too many attempts. Please try again later.', redeemFailed: 'Redemption could not finish. Retrying the same code will not credit your balance twice.',

  demoNotice: 'Payment preview: no money is charged or added to your balance.',
  demoScan: 'Demo QR code (not a WeChat payment code)', demoPending: 'Order created, awaiting payment. The demo stops here.',
  demoReset: 'Choose another amount',
  recharge: 'Recharge', buy: 'Recharge {amount}',
  paymentMethod: 'Payment method', wechatPay: 'WeChat Pay', confirmRecharge: 'Confirm recharge',
  scan: 'Scan with WeChat to pay', pending: 'Waiting for payment confirmation. Refresh the balance after crediting.',
  paid: 'Payment confirmed and balance credited.', expired: 'The payment code expired. Payment is being checked; please do not pay again.', closed: 'The order is closed. You can start a new recharge.',
  failed: 'The operation could not finish. Please retry later. Payment status will be checked automatically; please do not pay again.',
  creating: 'Creating order…', order: 'Order', refresh: 'Refresh balance',
  empty: 'No transactions yet', balance: 'Available balance', frozen: 'Frozen amount', spent: 'Total spent',
  debt: 'Outstanding usage will be paid first from your next recharge.', close: 'Hide payment code',
}

export const editionMessages = {
  async load(locale) { return { commerce: locale === 'zh' ? zh : en } },
} satisfies EditionMessagesContract
