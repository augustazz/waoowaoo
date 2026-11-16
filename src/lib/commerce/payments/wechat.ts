import { createDecipheriv, createHash, randomBytes, sign, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { CommerceError } from '../errors'
import { readResponseBufferWithLimit } from '@/lib/http/body-limits'
import type { NativePaymentProvider, PaidPayment, PaymentQueryResult } from './types'

export interface WechatPayConfig {
  readonly appId: string
  readonly merchantId: string
  readonly merchantSerial: string
  readonly privateKey: string
  readonly apiV3Key: string
  readonly platformKeys: Readonly<Record<string, string>>
  readonly notifyUrl: string
}

const transactionSchema = z.object({
  appid: z.string().min(1).max(64),
  mchid: z.string().min(1).max(64),
  out_trade_no: z.string().regex(/^[a-f0-9]{32}$/),
  transaction_id: z.string().min(1).max(64),
  trade_state: z.literal('SUCCESS'),
  success_time: z.string().datetime({ offset: true }),
  amount: z.object({ total: z.number().int().positive().max(2_147_483_647), currency: z.string().length(3) }),
})

function parsePaidPayment(value: unknown): PaidPayment {
  const parsed = transactionSchema.safeParse(value)
  if (!parsed.success) throw new CommerceError('PAYMENT_TRANSACTION_INVALID', 400)
  const tx = parsed.data
  return {
    orderId: tx.out_trade_no,
    transactionId: tx.transaction_id,
    merchantId: tx.mchid,
    appId: tx.appid,
    amountFen: tx.amount.total,
    currency: tx.amount.currency,
    paidAt: new Date(tx.success_time),
  }
}

// WeChat Pay API v3: exact UTF-8 bytes, including the final newline.
export function wechatAuthorization(input: {
  method: string
  path: string
  body: string
  timestamp: string
  nonce: string
  config: Pick<WechatPayConfig, 'merchantId' | 'merchantSerial' | 'privateKey'>
}): string {
  const message = `${input.method}\n${input.path}\n${input.timestamp}\n${input.nonce}\n${input.body}\n`
  const signature = sign('RSA-SHA256', Buffer.from(message), input.config.privateKey).toString('base64')
  return `WECHATPAY2-SHA256-RSA2048 mchid="${input.config.merchantId}",nonce_str="${input.nonce}",timestamp="${input.timestamp}",serial_no="${input.config.merchantSerial}",signature="${signature}"`
}

export function verifyWechatMessage(
  headers: Headers,
  body: string,
  platformKeys: Readonly<Record<string, string>>,
  now = Date.now(),
): void {
  const timestamp = headers.get('wechatpay-timestamp') || ''
  const nonce = headers.get('wechatpay-nonce') || ''
  const signature = headers.get('wechatpay-signature') || ''
  const serial = headers.get('wechatpay-serial') || ''
  const key = Object.hasOwn(platformKeys, serial) ? platformKeys[serial] : undefined
  if (
    !key || !/^\d{10}$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300
    || !nonce || nonce.length > 128 || !signature || signature.length > 1024
  ) throw new CommerceError('PAYMENT_SIGNATURE_INVALID', 401)
  try {
    if (!verify('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${body}\n`), key, Buffer.from(signature, 'base64'))) {
      throw new Error('invalid signature')
    }
  } catch (cause) {
    throw new CommerceError('PAYMENT_SIGNATURE_INVALID', 401, { cause })
  }
}

export function decryptWechatResource(resource: unknown, apiV3Key: string): unknown {
  const parsed = z.object({
    algorithm: z.literal('AEAD_AES_256_GCM'),
    ciphertext: z.string().min(24).max(128 * 1024),
    nonce: z.string().length(12),
    associated_data: z.string().max(128).optional(),
  }).safeParse(resource)
  if (!parsed.success || Buffer.byteLength(apiV3Key) !== 32) {
    throw new CommerceError('PAYMENT_RESOURCE_INVALID', 400)
  }
  try {
    const data = parsed.data
    const ciphertext = Buffer.from(data.ciphertext, 'base64')
    if (ciphertext.length < 16) throw new Error('missing tag')
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(apiV3Key), Buffer.from(data.nonce))
    decipher.setAuthTag(ciphertext.subarray(-16))
    decipher.setAAD(Buffer.from(data.associated_data || ''))
    return JSON.parse(Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]).toString('utf8')) as unknown
  } catch (cause) {
    throw new CommerceError('PAYMENT_RESOURCE_INVALID', 400, { cause })
  }
}

export class WechatNativePaymentProvider implements NativePaymentProvider {
  readonly id = 'wechat' as const
  readonly merchantId: string
  readonly appId: string

  constructor(private readonly config: WechatPayConfig) {
    this.merchantId = config.merchantId
    this.appId = config.appId
  }

  private async request(method: string, path: string, value?: Record<string, unknown>): Promise<unknown> {
    const body = value ? JSON.stringify(value) : ''
    const response = await fetch(`https://api.mch.weixin.qq.com${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'commercial-payments/1',
        Authorization: wechatAuthorization({
          method, path, body, config: this.config,
          timestamp: String(Math.floor(Date.now() / 1000)),
          nonce: randomBytes(16).toString('hex'),
        }),
      },
      body: body || undefined,
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
      cache: 'no-store',
    })
    // Success and authenticated business errors are both verified before use.
    const text = (await readResponseBufferWithLimit(response, 128 * 1024, 'payment provider response')).toString('utf8')
    try { verifyWechatMessage(response.headers, text, this.config.platformKeys) } catch (cause) {
      throw new CommerceError('PAYMENT_PROVIDER_RESPONSE_UNVERIFIED', 502, { cause })
    }
    let payload: unknown
    try { payload = text ? JSON.parse(text) : null } catch (cause) {
      throw new CommerceError('PAYMENT_PROVIDER_RESPONSE_INVALID', 502, { cause })
    }
    if (!response.ok) {
      const code = z.object({ code: z.string() }).safeParse(payload)
      if (code.success && code.data.code === 'ORDER_NOT_EXIST') {
        throw new CommerceError('PAYMENT_ORDER_NOT_FOUND_AT_PROVIDER', 404)
      }
      // Never forward provider messages/credentials to clients or application logs.
      throw new CommerceError('PAYMENT_PROVIDER_REJECTED', 502)
    }
    return payload
  }

  async create(input: Parameters<NativePaymentProvider['create']>[0]) {
    const payload = await this.request('POST', '/v3/pay/transactions/native', {
      appid: this.appId,
      mchid: this.merchantId,
      description: input.description,
      out_trade_no: input.orderId,
      notify_url: this.config.notifyUrl,
      time_expire: input.expiresAt.toISOString(),
      amount: { total: input.amountFen, currency: input.currency },
    })
    const parsed = z.object({ code_url: z.string().startsWith('weixin://wxpay/').max(2048) }).safeParse(payload)
    if (!parsed.success) throw new CommerceError('PAYMENT_PROVIDER_RESPONSE_INVALID', 502)
    return { codeUrl: parsed.data.code_url }
  }

  async query(orderId: string): Promise<PaymentQueryResult> {
    let value: unknown
    try {
      value = await this.request('GET', `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderId)}?mchid=${encodeURIComponent(this.merchantId)}`)
    } catch (error) {
      if (error instanceof CommerceError && error.code === 'PAYMENT_ORDER_NOT_FOUND_AT_PROVIDER') return { status: 'not_found' }
      throw error
    }
    const state = z.object({ trade_state: z.string() }).safeParse(value)
    if (!state.success) throw new CommerceError('PAYMENT_PROVIDER_RESPONSE_INVALID', 502)
    if (state.data.trade_state === 'SUCCESS') return { status: 'paid', payment: parsePaidPayment(value) }
    if (['CLOSED', 'REVOKED', 'PAYERROR'].includes(state.data.trade_state)) return { status: 'closed' }
    if (['NOTPAY', 'USERPAYING'].includes(state.data.trade_state)) return { status: 'pending' }
    throw new CommerceError('PAYMENT_PROVIDER_RESPONSE_INVALID', 502)
  }

  async close(orderId: string): Promise<void> {
    await this.request('POST', `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderId)}/close`, { mchid: this.merchantId })
  }

  verifyWebhook(headers: Headers, body: string) {
    verifyWechatMessage(headers, body, this.config.platformKeys)
    let value: unknown
    try { value = JSON.parse(body) as unknown } catch (cause) { throw new CommerceError('PAYMENT_EVENT_INVALID', 400, { cause }) }
    const event = z.object({
      id: z.string().min(1).max(128),
      event_type: z.literal('TRANSACTION.SUCCESS'),
      resource_type: z.literal('encrypt-resource'),
      resource: z.unknown(),
    }).safeParse(value)
    if (!event.success) throw new CommerceError('PAYMENT_EVENT_INVALID', 400)
    const payment = parsePaidPayment(decryptWechatResource(event.data.resource, this.config.apiV3Key))
    if (payment.merchantId !== this.merchantId || payment.appId !== this.appId) {
      throw new CommerceError('PAYMENT_MERCHANT_MISMATCH', 400)
    }
    return { eventId: event.data.id, payloadHash: createHash('sha256').update(body).digest('hex'), payment }
  }
}

export function paymentsEnabled(): boolean {
  return process.env.COMMERCIAL_PAYMENTS_ENABLED === 'true'
}

export function createWechatPaymentProvider(): NativePaymentProvider {
  // Disabling new checkouts must never disable callbacks or in-flight recovery.
  const required = (name: string): string => {
    const value = process.env[name]?.trim()
    if (!value) throw new CommerceError('PAYMENT_CONFIGURATION_REQUIRED', 503)
    return value
  }
  try {
    const notifyUrl = new URL(required('WECHATPAY_NOTIFY_URL'))
    if (notifyUrl.protocol !== 'https:' || notifyUrl.username || notifyUrl.password || notifyUrl.search || notifyUrl.hash
      || notifyUrl.pathname !== '/api/payments/webhooks/wechat') throw new Error('invalid notify URL')
    const paths: unknown = JSON.parse(required('WECHATPAY_PLATFORM_KEY_FILES'))
    const parsed = z.record(z.string().min(1), z.string().min(1)).parse(paths)
    if (!Object.keys(parsed).length) throw new Error('empty platform key ring')
    const apiV3Key = required('WECHATPAY_API_V3_KEY')
    if (Buffer.byteLength(apiV3Key) !== 32) throw new Error('invalid API key length')
    const merchantId = required('WECHATPAY_MERCHANT_ID')
    const merchantSerial = required('WECHATPAY_MERCHANT_SERIAL')
    const appId = required('WECHATPAY_APP_ID')
    if (!/^\d+$/.test(merchantId) || !/^[A-Fa-f0-9]+$/.test(merchantSerial) || !/^[A-Za-z0-9]+$/.test(appId)) throw new Error('invalid merchant identity')
    return new WechatNativePaymentProvider({
      appId, merchantId, merchantSerial, apiV3Key,
      privateKey: readFileSync(required('WECHATPAY_PRIVATE_KEY_FILE'), 'utf8'),
      platformKeys: Object.fromEntries(Object.entries(parsed).map(([id, file]) => [id, readFileSync(file, 'utf8')])),
      notifyUrl: notifyUrl.toString(),
    })
  } catch (error) {
    if (error instanceof CommerceError) throw error
    throw new CommerceError('PAYMENT_CONFIGURATION_INVALID', 503, { cause: error })
  }
}
