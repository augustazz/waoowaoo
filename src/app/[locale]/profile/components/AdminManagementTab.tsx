'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { apiFetch } from '@/lib/api-fetch'
import { formatCny, parseCnyToFen } from '@/lib/billing/currency'
import { AppIcon } from '@/components/ui/icons'

type AdminTab = 'codes' | 'users' | 'audit'

type BatchStatus = 'active' | 'partial' | 'expired' | 'disabled' | 'redeemed'

interface BatchRow {
  id: string
  amountFen: number
  codeCount: number
  redeemedCount: number
  status: BatchStatus
  expiresAt: string | null
  disabledAt: string | null
  createdAt: string
}

interface CodeRow {
  id: string
  amountFen: number
  status: 'active' | 'redeemed' | 'disabled' | 'expired'
  redeemedAt: string | null
  redeemedBy: string | null
  createdAt: string
}

interface UserRow {
  id: string
  name: string
  email: string | null
  createdAt: string
  balanceFen: number
  frozenFen: number
  totalSpentFen: number
  assistantModelKey: string | null
}

interface ModelView {
  userId: string
  supported: boolean
  platformDefaultModelKey: string | null
  policy: { modelKey: string; updatedBy: string; updatedAt: string } | null
  effectiveModelKey: string | null
  source: 'user' | 'platform' | 'unavailable'
  fallback: boolean
  fallbackReason: string | null
  unavailableReason: string | null
  candidates: Array<{ modelKey: string; name: string }>
}

interface UserDetail extends UserRow {
  prepaidMicrofen: string
  outstandingMicrofen: string
}

interface TransactionRow {
  id: string
  type: string
  amountFen: number
  balanceAfterFen: number
  description: string | null
  action: string | null
  projectId: string | null
  createdAt: string
}

interface AuditRow {
  id: string
  actorId: string
  action: string
  targetType: string
  targetId: string
  result: string
  detail: unknown
  createdAt: string
}

async function readErrorCode(response: Response): Promise<string> {
  try {
    const payload: unknown = await response.json()
    if (payload && typeof payload === 'object' && 'error' in payload) {
      const error = (payload as { error?: { code?: unknown } }).error
      if (error && typeof error.code === 'string') return error.code
    }
  } catch {
    // fall through to the generic code
  }
  return `HTTP_${response.status}`
}

function formatDateTime(value: string | null): string {
  if (!value) return '—'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === 'redeemed' ? 'bg-emerald-100 text-emerald-800'
      : status === 'disabled' ? 'bg-red-100 text-red-800'
        : status === 'expired' ? 'bg-amber-100 text-amber-900'
          : 'bg-sky-100 text-sky-800'
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{status}</span>
}

/**
 * Keeps one Idempotency-Key for the current issuance payload, then rotates it
 * after success or a 409. A 409 means the key is already bound to a different
 * payload, so reusing it would fail forever. Network/5xx failures keep the key
 * so a manual retry still replays safely.
 */
function useIdempotencyKey() {
  const ref = useRef<string | null>(null)
  const key = useCallback(() => {
    if (!ref.current) ref.current = crypto.randomUUID()
    return ref.current
  }, [])
  const rotate = useCallback(() => {
    ref.current = crypto.randomUUID()
  }, [])
  return { key, rotate }
}

function CodesPanel() {
  const t = useTranslations('profile.adminArea')
  const [amount, setAmount] = useState('')
  const [count, setCount] = useState('1')
  const [expiresAt, setExpiresAt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issuedCodes, setIssuedCodes] = useState<string[] | null>(null)
  const [batches, setBatches] = useState<BatchRow[]>([])
  const [listBusy, setListBusy] = useState(false)
  const [expanded, setExpanded] = useState<{ batchId: string; codes: CodeRow[] } | null>(null)
  const idempotencyKey = useIdempotencyKey()

  const loadBatches = useCallback(async () => {
    setListBusy(true)
    try {
      const response = await apiFetch('/api/admin/redemption/batches?pageSize=50')
      if (!response.ok) throw new Error(await readErrorCode(response))
      const payload = await response.json() as { batches?: BatchRow[] }
      setBatches(Array.isArray(payload.batches) ? payload.batches : [])
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'LOAD_FAILED')
    } finally {
      setListBusy(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the batch list once on mount.
    void loadBatches()
  }, [loadBatches])

  async function issue(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    setIssuedCodes(null)
    try {
      const amountFen = parseCnyToFen(amount)
      const parsedCount = Number(count)
      if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 100) {
        throw new Error('INVALID_COUNT')
      }
      const response = await apiFetch('/api/admin/redemption/batches', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey.key(),
        },
        body: JSON.stringify({
          amountFen,
          count: parsedCount,
          ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
        }),
      })
      if (!response.ok) {
        const code = await readErrorCode(response)
        // A 409 binds this key to a different payload; only a new key can succeed.
        if (response.status === 409) idempotencyKey.rotate()
        throw new Error(code)
      }
      // The batch exists now, including an idempotent replay, so the next
      // issuance must use a fresh key instead of returning codes: null forever.
      idempotencyKey.rotate()
      const payload = await response.json() as { codes?: string[] | null; replayed?: boolean }
      setIssuedCodes(Array.isArray(payload.codes) ? payload.codes : [])
      setAmount('')
      setCount('1')
      setExpiresAt('')
      await loadBatches()
    } catch (issueError) {
      setError(issueError instanceof Error ? issueError.message : 'ISSUE_FAILED')
    } finally {
      setBusy(false)
    }
  }

  async function disableBatch(batchId: string) {
    if (!window.confirm(t('codes.disableConfirm'))) return
    setError(null)
    try {
      const response = await apiFetch(`/api/admin/redemption/batches/${batchId}`, { method: 'DELETE' })
      if (!response.ok) throw new Error(await readErrorCode(response))
      await loadBatches()
      setExpanded(null)
    } catch (disableError) {
      setError(disableError instanceof Error ? disableError.message : 'DISABLE_FAILED')
    }
  }

  async function openBatch(batchId: string) {
    if (expanded?.batchId === batchId) {
      setExpanded(null)
      return
    }
    setError(null)
    try {
      const response = await apiFetch(`/api/admin/redemption/batches/${batchId}`)
      if (!response.ok) throw new Error(await readErrorCode(response))
      const payload = await response.json() as { codes?: CodeRow[] }
      setExpanded({ batchId, codes: Array.isArray(payload.codes) ? payload.codes : [] })
    } catch (detailError) {
      setError(detailError instanceof Error ? detailError.message : 'LOAD_FAILED')
    }
  }

  const downloadCodes = useCallback(() => {
    if (!issuedCodes?.length) return
    const blob = new Blob([`${issuedCodes.join('\n')}\n`], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `redemption-codes-${new Date().toISOString().slice(0, 10)}.txt`
    anchor.click()
    URL.revokeObjectURL(url)
  }, [issuedCodes])

  return (
    <div className="space-y-6">
      <section className="glass-surface-elevated space-y-4 rounded-xl p-6">
        <div>
          <h2 className="text-lg font-semibold">{t('codes.createTitle')}</h2>
          <p className="mt-1 text-sm text-[var(--glass-text-secondary)]">{t('codes.createHint')}</p>
        </div>
        <form className="grid gap-3 sm:grid-cols-3" onSubmit={(event) => void issue(event)}>
          <label className="text-sm">
            <span className="mb-1 block text-[var(--glass-text-secondary)]">{t('codes.amount')}</span>
            <input className="w-full rounded-lg border bg-transparent px-3 py-2" inputMode="decimal" placeholder="100.00" value={amount} onChange={(event) => setAmount(event.target.value)} required disabled={busy} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-[var(--glass-text-secondary)]">{t('codes.count')}</span>
            <input className="w-full rounded-lg border bg-transparent px-3 py-2" inputMode="numeric" value={count} onChange={(event) => setCount(event.target.value)} required disabled={busy} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-[var(--glass-text-secondary)]">{t('codes.expiresAt')}</span>
            <input className="w-full rounded-lg border bg-transparent px-3 py-2" type="datetime-local" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} disabled={busy} />
          </label>
          <div className="sm:col-span-3">
            <button className="glass-btn-base glass-btn-primary px-5 py-2 disabled:opacity-50" type="submit" disabled={busy || !amount.trim()}>
              {t(busy ? 'codes.issuing' : 'codes.issue')}
            </button>
          </div>
        </form>
        {error ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{t('common.requestFailed')}: {error}</p> : null}
        {issuedCodes ? (
          <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
            <p className="text-sm font-semibold">{t('codes.shownOnce')}</p>
            {issuedCodes.length === 0 ? (
              <p className="text-sm">{t('codes.replayed')}</p>
            ) : (
              <>
                <textarea className="h-32 w-full rounded-lg border bg-white/70 p-2 font-mono text-xs" readOnly value={issuedCodes.join('\n')} />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="glass-btn-base glass-btn-secondary px-4 py-2 text-sm" onClick={() => void navigator.clipboard.writeText(issuedCodes.join('\n'))}>{t('codes.copyAll')}</button>
                  <button type="button" className="glass-btn-base glass-btn-secondary px-4 py-2 text-sm" onClick={downloadCodes}>{t('codes.download')}</button>
                  <button type="button" className="glass-btn-base glass-btn-secondary px-4 py-2 text-sm" onClick={() => setIssuedCodes(null)}>{t('codes.hide')}</button>
                </div>
              </>
            )}
          </div>
        ) : null}
      </section>

      <section className="glass-surface-elevated space-y-3 rounded-xl p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{t('codes.listTitle')}</h2>
          <button type="button" className="glass-btn-base glass-btn-secondary px-4 py-2 text-sm" onClick={() => void loadBatches()} disabled={listBusy}>{t('common.refresh')}</button>
        </div>
        {batches.length === 0 ? <p className="text-sm text-[var(--glass-text-secondary)]">{t('common.empty')}</p> : (
          <div className="space-y-2">
            {batches.map((batch) => (
              <div key={batch.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono text-xs text-[var(--glass-text-tertiary)]">{batch.id.slice(0, 8)}</span>
                  <span className="font-semibold">{formatCny(batch.amountFen)}</span>
                  <span className="text-sm">{batch.redeemedCount}/{batch.codeCount}</span>
                  <StatusBadge status={batch.status} />
                  <span className="text-xs text-[var(--glass-text-tertiary)]">{formatDateTime(batch.createdAt)}</span>
                  <div className="ml-auto flex gap-2">
                    <button type="button" className="text-sm underline" onClick={() => void openBatch(batch.id)}>{t(expanded?.batchId === batch.id ? 'codes.collapse' : 'codes.details')}</button>
                    {batch.status !== 'redeemed' && batch.status !== 'disabled' ? (
                      <button type="button" className="text-sm text-red-700 underline" onClick={() => void disableBatch(batch.id)}>{t('codes.disable')}</button>
                    ) : null}
                  </div>
                </div>
                {expanded?.batchId === batch.id ? (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="text-[var(--glass-text-tertiary)]">
                          <th className="p-1">{t('codes.codeId')}</th>
                          <th className="p-1">{t('codes.status')}</th>
                          <th className="p-1">{t('codes.redeemedBy')}</th>
                          <th className="p-1">{t('codes.redeemedAt')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {expanded.codes.map((code) => (
                          <tr key={code.id} className="border-t">
                            <td className="p-1 font-mono">{code.id.slice(0, 8)}</td>
                            <td className="p-1"><StatusBadge status={code.status} /></td>
                            <td className="p-1 font-mono">{code.redeemedBy ?? '—'}</td>
                            <td className="p-1">{formatDateTime(code.redeemedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function UsersPanel() {
  const t = useTranslations('profile.adminArea')
  const [query, setQuery] = useState('')
  const [users, setUsers] = useState<UserRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<UserDetail | null>(null)
  const [model, setModel] = useState<ModelView | null>(null)
  const [transactions, setTransactions] = useState<TransactionRow[]>([])
  const [modelChoice, setModelChoice] = useState('')
  const [saving, setSaving] = useState(false)

  const search = useCallback(async (value: string) => {
    setBusy(true)
    setError(null)
    try {
      const params = new URLSearchParams({ pageSize: '20' })
      if (value.trim()) params.set('query', value.trim())
      const response = await apiFetch(`/api/admin/users?${params.toString()}`)
      if (!response.ok) throw new Error(await readErrorCode(response))
      const payload = await response.json() as { users?: UserRow[] }
      setUsers(Array.isArray(payload.users) ? payload.users : [])
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : 'LOAD_FAILED')
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the user list once on mount.
    void search('')
  }, [search])

  const selectUser = useCallback(async (userId: string) => {
    setError(null)
    setSelected(null)
    setModel(null)
    setTransactions([])
    try {
      const [detailResponse, modelResponse, transactionsResponse] = await Promise.all([
        apiFetch(`/api/admin/users/${userId}`),
        apiFetch(`/api/admin/users/${userId}/model`),
        apiFetch(`/api/admin/users/${userId}/transactions?pageSize=10`),
      ])
      if (!detailResponse.ok) throw new Error(await readErrorCode(detailResponse))
      if (!modelResponse.ok) throw new Error(await readErrorCode(modelResponse))
      if (!transactionsResponse.ok) throw new Error(await readErrorCode(transactionsResponse))
      const detail = await detailResponse.json() as { user?: UserDetail }
      const modelPayload = await modelResponse.json() as { model?: ModelView }
      const transactionPayload = await transactionsResponse.json() as { transactions?: TransactionRow[] }
      if (detail.user) setSelected(detail.user)
      if (modelPayload.model) {
        setModel(modelPayload.model)
        setModelChoice(
          modelPayload.model.effectiveModelKey
          ?? modelPayload.model.candidates[0]?.modelKey
          ?? '',
        )
      }
      setTransactions(Array.isArray(transactionPayload.transactions) ? transactionPayload.transactions : [])
    } catch (selectError) {
      setError(selectError instanceof Error ? selectError.message : 'LOAD_FAILED')
    }
  }, [])

  async function saveModel(reset: boolean) {
    if (!selected || saving || !model?.supported) return
    setSaving(true)
    setError(null)
    try {
      const response = reset
        ? await apiFetch(`/api/admin/users/${selected.id}/model`, { method: 'DELETE' })
        : await apiFetch(`/api/admin/users/${selected.id}/model`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelKey: modelChoice }),
        })
      if (!response.ok) throw new Error(await readErrorCode(response))
      const payload = await response.json() as { model?: ModelView }
      if (payload.model) {
        setModel(payload.model)
        setModelChoice(
          payload.model.effectiveModelKey
          ?? payload.model.candidates[0]?.modelKey
          ?? '',
        )
      }
      await search(query)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'SAVE_FAILED')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      <section className="glass-surface-elevated space-y-3 rounded-xl p-6">
        <h2 className="text-lg font-semibold">{t('users.searchTitle')}</h2>
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void search(query) }}>
          <input className="min-w-0 flex-1 rounded-lg border bg-transparent px-3 py-2" placeholder={t('users.searchPlaceholder')} value={query} onChange={(event) => setQuery(event.target.value)} maxLength={64} />
          <button className="glass-btn-base glass-btn-primary px-5 py-2 disabled:opacity-50" type="submit" disabled={busy}>{t('users.search')}</button>
        </form>
        {error ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{t('common.requestFailed')}: {error}</p> : null}
        {users.length === 0 ? <p className="text-sm text-[var(--glass-text-secondary)]">{t('common.empty')}</p> : (
          <ul className="divide-y rounded-lg border">
            {users.map((user) => (
              <li key={user.id}>
                <button type="button" className="flex w-full flex-wrap items-center gap-3 p-3 text-left hover:bg-[var(--glass-tone-soft)]" onClick={() => void selectUser(user.id)}>
                  <span className="font-medium">{user.name}</span>
                  <span className="font-mono text-xs text-[var(--glass-text-tertiary)]">{user.id.slice(0, 8)}</span>
                  <span className="text-sm">{formatCny(user.balanceFen)}</span>
                  <span className="text-xs text-[var(--glass-text-tertiary)]">{user.assistantModelKey ?? t('users.inheritDefault')}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {selected && model ? (
        <section className="glass-surface-elevated space-y-5 rounded-xl p-6">
          <div>
            <h2 className="text-lg font-semibold">{selected.name}</h2>
            <p className="mt-1 font-mono text-xs text-[var(--glass-text-tertiary)]">{selected.id}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div><p className="text-sm text-[var(--glass-text-secondary)]">{t('users.balance')}</p><p className="text-xl font-semibold">{formatCny(selected.balanceFen)}</p></div>
            <div><p className="text-sm text-[var(--glass-text-secondary)]">{t('users.frozen')}</p><p className="text-xl font-semibold">{formatCny(selected.frozenFen)}</p></div>
            <div><p className="text-sm text-[var(--glass-text-secondary)]">{t('users.totalSpent')}</p><p className="text-xl font-semibold">{formatCny(selected.totalSpentFen)}</p></div>
          </div>

          <div className="space-y-3 rounded-xl border p-4">
            <h3 className="font-semibold">{t('users.modelTitle')}</h3>
            <p className="text-sm text-[var(--glass-text-secondary)]">
              {t('users.effectiveModel')}: <span className="font-mono">{model.effectiveModelKey ?? '—'}</span>
              {' · '}
              {t(model.source === 'user'
                ? 'users.sourceUser'
                : model.source === 'platform'
                  ? 'users.sourcePlatform'
                  : 'users.sourceUnavailable')}
            </p>
            {model.unavailableReason ? (
              <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" role="status">
                {t(model.unavailableReason === 'PLATFORM_CREDENTIALS_REQUIRED'
                  ? 'users.modelUnsupported'
                  : 'users.modelUnavailable', { reason: model.unavailableReason })}
              </p>
            ) : null}
            {model.fallback ? <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" role="status">{t('users.fallback', { model: model.effectiveModelKey ?? '' })}</p> : null}
            {model.policy ? <p className="text-xs text-[var(--glass-text-tertiary)]">{t('users.updatedBy', { actor: model.policy.updatedBy, time: formatDateTime(model.policy.updatedAt) })}</p> : null}
            <div className="flex flex-wrap items-center gap-2">
              <select className="min-w-0 flex-1 rounded-lg border bg-transparent px-3 py-2 text-sm disabled:opacity-50" value={modelChoice} onChange={(event) => setModelChoice(event.target.value)} disabled={!model.supported || model.candidates.length === 0}>
                {model.candidates.length === 0 ? <option value="">—</option> : null}
                {model.candidates.map((candidate) => (
                  <option key={candidate.modelKey} value={candidate.modelKey}>{candidate.name} · {candidate.modelKey}</option>
                ))}
              </select>
              <button type="button" className="glass-btn-base glass-btn-primary px-4 py-2 text-sm disabled:opacity-50" onClick={() => void saveModel(false)} disabled={saving || !model.supported || !modelChoice}>{t(saving ? 'users.saving' : 'users.saveModel')}</button>
              <button type="button" className="glass-btn-base glass-btn-secondary px-4 py-2 text-sm disabled:opacity-50" onClick={() => void saveModel(true)} disabled={saving || !model.supported || !model.policy}>{t('users.resetModel')}</button>
            </div>
            {model.platformDefaultModelKey ? <p className="text-xs text-[var(--glass-text-tertiary)]">{t('users.modelHint', { model: model.platformDefaultModelKey })}</p> : null}
          </div>

          <div>
            <h3 className="mb-2 font-semibold">{t('users.transactionsTitle')}</h3>
            {transactions.length === 0 ? <p className="text-sm text-[var(--glass-text-secondary)]">{t('common.empty')}</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="text-[var(--glass-text-tertiary)]">
                      <th className="p-2">{t('users.time')}</th>
                      <th className="p-2">{t('users.type')}</th>
                      <th className="p-2">{t('users.amount')}</th>
                      <th className="p-2">{t('users.balanceAfter')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {transactions.map((row) => (
                      <tr key={row.id} className="border-t">
                        <td className="p-2">{formatDateTime(row.createdAt)}</td>
                        <td className="p-2">{row.action ?? row.type}</td>
                        <td className="p-2">{row.amountFen > 0 ? '+' : ''}{formatCny(row.amountFen)}</td>
                        <td className="p-2">{formatCny(row.balanceAfterFen)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      ) : null}
    </div>
  )
}

function AuditPanel() {
  const t = useTranslations('profile.adminArea')
  const [logs, setLogs] = useState<AuditRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const response = await apiFetch('/api/admin/audit-logs?pageSize=30')
      if (!response.ok) throw new Error(await readErrorCode(response))
      const payload = await response.json() as { logs?: AuditRow[] }
      setLogs(Array.isArray(payload.logs) ? payload.logs : [])
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'LOAD_FAILED')
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Load the audit trail once on mount.
    void load()
  }, [load])

  return (
    <section className="glass-surface-elevated space-y-3 rounded-xl p-6">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">{t('audit.title')}</h2>
        <button type="button" className="glass-btn-base glass-btn-secondary px-4 py-2 text-sm" onClick={() => void load()} disabled={busy}>{t('common.refresh')}</button>
      </div>
      {error ? <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800" role="alert">{t('common.requestFailed')}: {error}</p> : null}
      {logs.length === 0 ? <p className="text-sm text-[var(--glass-text-secondary)]">{t('common.empty')}</p> : (
        <ul className="divide-y rounded-lg border text-sm">
          {logs.map((log) => (
            <li key={log.id} className="space-y-1 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{log.action}</span>
                <StatusBadge status={log.result} />
                <span className="text-xs text-[var(--glass-text-tertiary)]">{formatDateTime(log.createdAt)}</span>
              </div>
              <p className="text-xs text-[var(--glass-text-secondary)]">
                {log.targetType} · <span className="font-mono">{log.targetId}</span> · {log.actorId}
              </p>
              {log.detail ? <pre className="overflow-x-auto rounded bg-[var(--glass-tone-soft)] p-2 text-xs">{JSON.stringify(log.detail, null, 2)}</pre> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export default function AdminManagementTab() {
  const t = useTranslations('profile.adminArea')
  const [tab, setTab] = useState<AdminTab>('codes')
  const tabs: Array<{ key: AdminTab; label: string; icon: 'receipt' | 'user' | 'settingsHexAlt' }> = [
    { key: 'codes', label: t('tabs.codes'), icon: 'receipt' },
    { key: 'users', label: t('tabs.users'), icon: 'user' },
    { key: 'audit', label: t('tabs.audit'), icon: 'settingsHexAlt' },
  ]

  return (
    <div className="p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{t('title')}</h1>
          <p className="mt-1 text-sm text-[var(--glass-text-secondary)]">{t('description')}</p>
        </div>
      </div>
      <nav className="mb-6 flex flex-wrap gap-2">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            data-active={tab === item.key}
            className="glass-selection-control flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium"
          >
            <AppIcon name={item.icon} className="h-4 w-4" />
            {item.label}
          </button>
        ))}
      </nav>
      {tab === 'codes' ? <CodesPanel /> : tab === 'users' ? <UsersPanel /> : <AuditPanel />}
    </div>
  )
}
