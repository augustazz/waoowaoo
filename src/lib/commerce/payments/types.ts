export interface PaidPayment {
  readonly orderId: string
  readonly transactionId: string
  readonly merchantId: string
  readonly appId: string
  readonly amountFen: number
  readonly currency: string
  readonly paidAt: Date
}

export interface VerifiedPaymentEvent {
  readonly eventId: string
  readonly payloadHash: string
  readonly payment: PaidPayment
}

export type PaymentQueryResult =
  | { readonly status: 'paid'; readonly payment: PaidPayment }
  | { readonly status: 'pending' | 'closed' | 'not_found' }

export interface NativePaymentProvider {
  readonly id: 'wechat' | 'demo'
  readonly merchantId: string
  readonly appId: string
  create(input: {
    orderId: string
    description: string
    amountFen: number
    currency: string
    expiresAt: Date
  }): Promise<{ codeUrl: string }>
  query(orderId: string): Promise<PaymentQueryResult>
  close(orderId: string): Promise<void>
  verifyWebhook(headers: Headers, body: string): VerifiedPaymentEvent
}
