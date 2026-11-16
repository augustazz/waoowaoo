import { createCipheriv, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { WechatNativePaymentProvider } from '@/lib/commerce/payments/wechat'

// Independent implementation of WeChat API v3's documented wire format. These
// are ephemeral test keys, never merchant credentials or production fixtures.
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
export const platformPublicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
export const platformPrivateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
export const apiV3Key = '0123456789abcdef0123456789abcdef'
export const merchantId = '1900000001'
export const appId = 'wxcommercefixture'
export const platformKeyId = 'PUB_KEY_ID_TEST'

export function paymentProvider() {
  return new WechatNativePaymentProvider({
    appId, merchantId, merchantSerial: 'AABBCC', privateKey: platformPrivateKey,
    apiV3Key, platformKeys: { [platformKeyId]: platformPublicKey },
    notifyUrl: 'https://merchant.example/api/payments/webhooks/wechat',
  })
}

export function signedMessage(body: string, timestamp = Math.floor(Date.now() / 1000)) {
  const nonce = randomBytes(16).toString('hex')
  const signature = sign('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${body}\n`), platformPrivateKey).toString('base64')
  return new Headers({ 'Wechatpay-Timestamp': String(timestamp), 'Wechatpay-Nonce': nonce, 'Wechatpay-Signature': signature, 'Wechatpay-Serial': platformKeyId })
}

export function paymentWebhook(input: {
  orderId: string; eventId: string; transactionId: string; amountFen: number;
  currency?: string; merchant?: string; application?: string;
}) {
  const transaction = {
    appid: input.application ?? appId, mchid: input.merchant ?? merchantId,
    out_trade_no: input.orderId, transaction_id: input.transactionId,
    trade_state: 'SUCCESS', success_time: '2026-11-13T12:00:00+08:00',
    amount: { total: input.amountFen, currency: input.currency ?? 'CNY' },
  }
  const nonce = randomBytes(6).toString('hex')
  const associatedData = 'transaction'
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(apiV3Key), Buffer.from(nonce))
  cipher.setAAD(Buffer.from(associatedData))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(transaction)), cipher.final(), cipher.getAuthTag()])
  const body = JSON.stringify({ id: input.eventId, event_type: 'TRANSACTION.SUCCESS', resource_type: 'encrypt-resource', resource: {
    algorithm: 'AEAD_AES_256_GCM', ciphertext: encrypted.toString('base64'), associated_data: associatedData, nonce,
  } })
  return { body, headers: signedMessage(body) }
}
