'use client'

import { useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { useLocale, useTranslations } from 'next-intl'
import QRCode from 'qrcode'
import { z } from 'zod'
import { apiFetch } from '@/lib/api-fetch'
import type { ProfileBillingSectionProps, ProfileOverviewSectionProps, ProfileWalletSectionProps, ProfileTransactionItem } from '@/lib/edition/contracts/client'
import { getProfileTransactionKindTranslationKey } from '@/lib/profile/transaction-labels'
import { formatCny } from '@/lib/billing/currency'

const orderSchema = z.object({
  id: z.string(), status: z.enum(['pending', 'paid', 'closed']), codeUrl: z.string().nullable(),
  expiresAt: z.string(), amountFen: z.number().int().nonnegative(),
  provider: z.enum(['wechat', 'demo']),
})
type Order = z.infer<typeof orderSchema>
const productsSchema = z.object({ enabled: z.boolean(), provider: z.enum(['wechat', 'demo']), products: z.array(z.object({ id: z.string(), amountFen: z.number().int().positive() })) })
type Product = z.infer<typeof productsSchema>['products'][number]

function NativeRecharge({ onRefresh }: { onRefresh: () => void }) {
  const t = useTranslations('commerce')
  const [products, setProducts] = useState<Product[]>([])
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null)
  const [order, setOrder] = useState<Order | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [demo, setDemo] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const request = useRef<{ productId: string; key: string } | null>(null)
  const refreshedPaidOrder = useRef<string | null>(null)
  // eslint-disable-next-line react-hooks/purity -- Order expiry is wall-clock state; polling re-renders with a fresh status.
  const expired = order?.status === 'pending' && new Date(order.expiresAt).getTime() <= Date.now()
  const active = order?.status === 'pending' && !expired

  useEffect(() => {
    const abort = new AbortController()
    void apiFetch('/api/payments/recharge/config', { signal: abort.signal }).then(async (response) => {
      if (!response.ok) throw new Error('configuration unavailable')
      const config = productsSchema.parse(await response.json())
      if (!abort.signal.aborted) {
        if (config.enabled) setProducts(config.products)
        setDemo(config.provider === 'demo')
      }
      const pending = sessionStorage.getItem('commerce.pending-order')
      if (pending) {
        const response = await apiFetch(`/api/payments/orders/${encodeURIComponent(pending)}`, { signal: abort.signal })
        if (response.status === 404) sessionStorage.removeItem('commerce.pending-order')
        else if (response.ok && !abort.signal.aborted) {
          const restored = orderSchema.parse(await response.json())
          setOrder(restored)
          const isExpired = restored.status === 'pending' && new Date(restored.expiresAt).getTime() <= Date.now()
          if (restored.status !== 'pending' || isExpired) {
            request.current = null
            sessionStorage.removeItem('commerce.checkout-request')
          }
        }
      }
    }).catch(() => { if (!abort.signal.aborted) setError(true) })
    return () => abort.abort()
  }, [])

  const orderId = order?.id
  const orderStatus = order?.status
  useEffect(() => {
    if (!orderId || orderStatus !== 'pending' || expired) return
    const abort = new AbortController()
    const timer = setInterval(() => {
      void apiFetch(`/api/payments/orders/${encodeURIComponent(orderId)}`, { signal: abort.signal }).then(async (response) => {
        if (!response.ok) throw new Error('payment status unavailable')
        const current = orderSchema.parse(await response.json())
        if (!abort.signal.aborted) { setOrder(current); setError(false) }
      }).catch(() => { if (!abort.signal.aborted) setError(true) })
    }, 4000)
    return () => { clearInterval(timer); abort.abort() }
  }, [orderId, orderStatus, expired])

  useEffect(() => {
    if (order?.status !== 'paid' || refreshedPaidOrder.current === order.id) return
    refreshedPaidOrder.current = order.id
    request.current = null
    sessionStorage.removeItem('commerce.pending-order')
    sessionStorage.removeItem('commerce.checkout-request')
    onRefresh()
  }, [order?.id, order?.status, onRefresh])

  useEffect(() => {
    if (order?.codeUrl && canvas.current) {
      void QRCode.toCanvas(canvas.current, order.codeUrl, { width: 240, margin: 2 }).catch(() => setError(true))
    }
  }, [order?.codeUrl])

  async function checkout(productId: string) {
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      if (request.current?.productId !== productId) {
        const stored = sessionStorage.getItem('commerce.checkout-request')
        const parsed = stored ? z.object({ productId: z.string(), key: z.string() }).safeParse(JSON.parse(stored)) : null
        request.current = parsed?.success && parsed.data.productId === productId
          ? parsed.data : { productId, key: crypto.randomUUID() }
        sessionStorage.setItem('commerce.checkout-request', JSON.stringify(request.current))
      }
      const response = await apiFetch('/api/payments/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': request.current.key },
        body: JSON.stringify({ productId }),
      })
      if (!response.ok) throw new Error('checkout unavailable')
      const current = orderSchema.parse(await response.json())
      setOrder(current)
      sessionStorage.setItem('commerce.pending-order', current.id)
      if (current.status !== 'pending') {
        request.current = null
        sessionStorage.removeItem('commerce.checkout-request')
      }
    } catch { setError(true) } finally { setBusy(false) }
  }

  return <section className="glass-surface-elevated space-y-4 rounded-xl p-6">
    <h2 className="font-semibold">{t('recharge')}</h2>
    {demo && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" role="status">{t('demoNotice')}</p>}
    <div className="flex flex-wrap gap-3">
      {products.map((product) => <button className={`rounded-lg border px-4 py-2 disabled:opacity-50 ${selectedProductId === product.id ? 'border-blue-500 bg-blue-50 text-blue-700' : ''}`} key={product.id} aria-pressed={selectedProductId === product.id} disabled={busy || active} onClick={() => { setSelectedProductId(product.id); setOrder(null); setError(false) }}>
        {t('buy', { amount: formatCny(product.amountFen) })}
      </button>)}
    </div>
    {selectedProductId && !order && <div className="space-y-4">
      <fieldset disabled={busy}>
        <legend className="mb-2 text-sm font-medium">{t('paymentMethod')}</legend>
        <label className="flex w-fit cursor-pointer items-center gap-2 rounded-lg border px-4 py-3 text-sm">
          <input type="radio" name="wallet-payment-method" value="wechat" defaultChecked />
          {t('wechatPay')}
        </label>
      </fieldset>
      <button className="glass-btn-base glass-btn-primary px-5 py-2 disabled:opacity-50" disabled={busy} onClick={() => void checkout(selectedProductId)}>{t('confirmRecharge')}</button>
    </div>}
    {busy && <p role="status">{t('creating')}</p>}
    {error && <p role="alert">{t('failed')}</p>}
    {order && <div className="space-y-3">
      <p className="break-all text-sm">{t('order')}: {order.id}</p>
      <p>{formatCny(order.amountFen)}</p>
      {order.codeUrl && <><p>{t(order.provider === 'demo' ? 'demoScan' : 'scan')}</p><canvas ref={canvas} aria-label={t(order.provider === 'demo' ? 'demoScan' : 'scan')} /></>}
      <p role="status">{t(order.status === 'paid' ? 'paid' : order.status === 'closed' ? 'closed' : expired || !order.codeUrl ? 'expired' : order.provider === 'demo' ? 'demoPending' : 'pending')}</p>
      {order.status === 'paid' && <button className="rounded-lg border px-4 py-2" onClick={onRefresh}>{t('refresh')}</button>}
      {(order.status !== 'pending' || order.provider === 'demo' || expired) && <button className="ml-3 rounded-lg border px-4 py-2" onClick={() => {
        setOrder(null); setSelectedProductId(null); request.current = null
        sessionStorage.removeItem('commerce.pending-order'); sessionStorage.removeItem('commerce.checkout-request')
      }}>{t(order.provider === 'demo' ? 'demoReset' : 'close')}</button>}
    </div>}
  </section>
}

function Transactions({ transactions, timeZone }: { transactions: readonly ProfileTransactionItem[]; timeZone: string }) {
  const t = useTranslations('profile')
  const tc = useTranslations('commerce')
  const locale = useLocale()
  return <div className="glass-surface-elevated overflow-x-auto rounded-xl p-6">
    <h2 className="mb-3 font-semibold">{t('transactions')}</h2>
    {transactions.length === 0 ? <p>{tc('empty')}</p> : <table className="w-full text-left text-sm">
      <thead><tr>{['createdAt', 'transactionType'].map((key) => <th className="p-2" key={key}>{t(key)}</th>)}<th className="p-2">{tc('transactionAmount')}</th><th className="p-2">{tc('transactionBalance')}</th></tr></thead>
      <tbody>{transactions.map((item) => <tr className="border-t" key={item.id}>
        <td className="p-2">{new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone }).format(new Date(item.createdAt))}</td>
        <td className="p-2">{t(getProfileTransactionKindTranslationKey(item.type))}</td>
        <td className="p-2">{(item.amountFen ?? 0) > 0 ? '+' : ''}{item.amountFen === undefined ? '—' : formatCny(item.amountFen)}</td>
        <td className="p-2">{item.balanceAfterFen === undefined ? '—' : formatCny(item.balanceAfterFen)}</td>
      </tr>)}</tbody>
    </table>}
  </div>
}

function RedeemAmount({ onRefresh }: { onRefresh: () => void }) {
  const t = useTranslations('commerce')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null)

  async function redeem(event: React.FormEvent) {
    event.preventDefault()
    if (busy || !code.trim()) return
    setBusy(true)
    setNotice(null)
    try {
      const response = await apiFetch('/api/wallet/redeem', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      })
      const result = z.object({ status: z.enum(['redeemed', 'already_redeemed']), amountFen: z.number().int().positive() })
      if (!response.ok) {
        const body = z.object({ error: z.object({ code: z.string() }) }).safeParse(await response.json())
        const errors: Record<string, string> = {
          REDEMPTION_CODE_INVALID: 'redeemInvalid', REDEMPTION_CODE_USED: 'redeemUsed',
          REDEMPTION_CODE_EXPIRED: 'redeemExpired', REDEMPTION_CODE_DISABLED: 'redeemDisabled',
          REDEMPTION_RATE_LIMITED: 'redeemRateLimited',
        }
        setNotice({ error: true, text: t(body.success ? errors[body.data.error.code] || 'redeemFailed' : 'redeemFailed') })
        return
      }
      const data = result.parse(await response.json())
      setNotice({ error: false, text: t(data.status === 'redeemed' ? 'redeemSuccess' : 'redeemAlready', { amount: formatCny(data.amountFen) }) })
      setCode('')
      onRefresh()
    } catch {
      // Outcome can be unknown after a network interruption. Retrying this code is safe.
      setNotice({ error: true, text: t('redeemFailed') })
    } finally { setBusy(false) }
  }

  return <section className="glass-surface-elevated space-y-4 rounded-xl p-6">
    <h2 className="font-semibold">{t('redeem')}</h2>
    <form className="space-y-3" onSubmit={(event) => void redeem(event)}>
      <input id="wallet-redemption-code" aria-label={t('redeemCode')} className="w-full rounded-lg border bg-transparent px-3 py-2 font-mono text-sm" autoComplete="off" spellCheck={false} maxLength={128} value={code} onChange={(event) => setCode(event.target.value)} placeholder="WAO-XXXX-XXXX-…" disabled={busy} required />
      <button className="glass-btn-base glass-btn-primary px-5 py-2 disabled:opacity-50" type="submit" disabled={busy || !code.trim()}>{t(busy ? 'redeeming' : 'redeemSubmit')}</button>
    </form>
    {notice && <p className={`rounded-lg p-3 text-sm ${notice.error ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-800'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
  </section>
}

export function ProfileOverviewSection({ onViewAllTransactions }: ProfileOverviewSectionProps) {
  const t = useTranslations('commerce')
  const { data: session } = useSession()
  return <section className="glass-surface-elevated space-y-5 rounded-xl p-6">
    <h2 className="text-xl font-semibold">{t('accountTitle')}</h2>
    <div><p className="text-lg font-medium">{session?.user?.name}</p>{session?.user?.email && <p className="text-sm text-[var(--glass-text-secondary)]">{session.user.email}</p>}</div>
    <p className="text-sm text-[var(--glass-text-secondary)]">{t('overviewHint')}</p>
    <button className="glass-btn-base glass-btn-primary px-5 py-2" onClick={onViewAllTransactions}>{t('openWallet')}</button>
  </section>
}

export function ProfileWalletSection({ balance, transactions, timeZone, showRecharge, paymentNotice, onRefresh }: ProfileWalletSectionProps) {
  const t = useTranslations('commerce')
  return <div className="space-y-5">
    <div className="flex items-center justify-between gap-3"><div><h2 className="text-xl font-semibold">{t('wallet')}</h2><p className="mt-1 text-sm text-[var(--glass-text-secondary)]">{t('walletHint')}</p></div><button className="glass-btn-base glass-btn-secondary px-4 py-2" onClick={onRefresh}>{t('refresh')}</button></div>
    {paymentNotice && <p role="status" className="glass-surface-elevated rounded-xl p-4">{paymentNotice}</p>}
    <div className="glass-surface-elevated grid grid-cols-1 gap-5 rounded-xl p-6 sm:grid-cols-3">
      {([['balance', balance?.balanceFen], ['frozen', balance?.frozenFen], ['spent', balance?.totalSpentFen]] as const).map(([key, amount]) => <div key={key}><p className="text-sm text-[var(--glass-text-secondary)]">{t(key)}</p><p className="mt-2 text-2xl font-semibold">{amount === undefined ? '—' : formatCny(amount)}</p></div>)}
    </div>
    {balance?.outstandingMicrofen && balance.outstandingMicrofen !== '0' && <p className="rounded-lg bg-amber-50 p-3 text-amber-900" role="alert">{t('debt')}</p>}
    <div className="grid items-start gap-5 xl:grid-cols-2">{showRecharge && <NativeRecharge onRefresh={onRefresh} />}<RedeemAmount onRefresh={onRefresh} /></div>
    <Transactions transactions={transactions} timeZone={timeZone} />
  </div>
}

export function ProfileBillingSection({ transactions, timeZone, onRefresh }: ProfileBillingSectionProps) {
  const t = useTranslations('profile')
  return <div className="space-y-4"><button className="rounded-lg border px-4 py-2" onClick={onRefresh}>{t('refresh')}</button><Transactions transactions={transactions} timeZone={timeZone} /></div>
}
