import { verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decryptWechatResource, verifyWechatMessage, wechatAuthorization } from '@/lib/commerce/payments/wechat'
import { apiV3Key, paymentProvider, paymentWebhook, platformKeyId, platformPrivateKey, platformPublicKey, signedMessage } from '../../helpers/commerce-wire'

describe('WeChat API v3 authenticated wire protocol', () => {
  it('signs the HTTP method, exact path/query, body and final newline', () => {
    const body = '{"amount":{"total":1000}}'
    const authorization = wechatAuthorization({ method: 'POST', path: '/v3/pay/transactions/native', body, timestamp: '1700000000', nonce: 'fixture-nonce', config: { merchantId: '1900000001', merchantSerial: 'AABB', privateKey: platformPrivateKey } })
    const signature = authorization.match(/signature="([^"]+)"/)?.[1]
    expect(signature).toBeDefined()
    expect(verify('RSA-SHA256', Buffer.from(`POST\n/v3/pay/transactions/native\n1700000000\nfixture-nonce\n${body}\n`), platformPublicKey, Buffer.from(signature!, 'base64'))).toBe(true)
    expect(verify('RSA-SHA256', Buffer.from(`POST\n/v3/pay/transactions/native\n1700000000\nfixture-nonce\n${body}`), platformPublicKey, Buffer.from(signature!, 'base64'))).toBe(false)
  })

  it('decrypts and verifies the real signature envelope, rejecting body tampering', () => {
    const wire = paymentWebhook({ orderId: 'a'.repeat(32), eventId: 'event-1', transactionId: 'wx-tx-1', amountFen: 1000 })
    const event = paymentProvider().verifyWebhook(wire.headers, wire.body)
    expect(event.payment.amountFen).toBe(1000)
    expect(event.payment.orderId).toBe('a'.repeat(32))
    expect(() => paymentProvider().verifyWebhook(wire.headers, wire.body + ' ')).toThrow('PAYMENT_SIGNATURE_INVALID')
  })

  it('rejects unknown trust keys and stale signed messages', () => {
    const body = '{}'
    const stale = signedMessage(body, Math.floor(Date.now() / 1000) - 301)
    expect(() => verifyWechatMessage(stale, body, { [platformKeyId]: platformPublicKey })).toThrow('PAYMENT_SIGNATURE_INVALID')
    const unknown = signedMessage(body)
    unknown.set('Wechatpay-Serial', 'attacker-key')
    expect(() => verifyWechatMessage(unknown, body, { [platformKeyId]: platformPublicKey })).toThrow('PAYMENT_SIGNATURE_INVALID')
  })

  it('rejects ciphertext authentication failure and other merchants', () => {
    const wire = paymentWebhook({ orderId: 'b'.repeat(32), eventId: 'event-2', transactionId: 'wx-tx-2', amountFen: 1000, merchant: '1900000002' })
    expect(() => paymentProvider().verifyWebhook(wire.headers, wire.body)).toThrow('PAYMENT_MERCHANT_MISMATCH')
    const envelope = JSON.parse(wire.body)
    const ciphertext = Buffer.from(envelope.resource.ciphertext, 'base64')
    ciphertext[0] ^= 1
    envelope.resource.ciphertext = ciphertext.toString('base64')
    expect(() => decryptWechatResource(envelope.resource, apiV3Key)).toThrow('PAYMENT_RESOURCE_INVALID')
  })
})
