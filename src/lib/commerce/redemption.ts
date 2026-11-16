import { createHash, randomBytes } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { grantRedemptionAmountInTransaction } from '@/lib/billing/ledger'
import { repayLlmDebtInTransaction } from './llm-settlement'
import { assertCommercialLedgerReady } from '@/lib/billing/storage-unit'
import { getPrismaErrorCode } from '@/lib/prisma-error'
import { CommerceError } from './errors'

const ISSUE_REQUEST_KEY = /^[A-Za-z0-9:_-]{8,128}$/
const MAX_BATCH_SIZE = 100
const MAX_AMOUNT_FEN = 10_000_000

function hashCode(raw: string): string {
  const normalized = raw.replace(/[\s-]/g, '').toUpperCase()
  if (!/^WAO[A-F0-9]{32}$/.test(normalized)) throw new CommerceError('REDEMPTION_CODE_INVALID', 400)
  return createHash('sha256').update(normalized).digest('hex')
}

function generateRawCode(): string {
  return `WAO-${randomBytes(16).toString('hex').toUpperCase().match(/.{4}/g)!.join('-')}`
}

export interface RedemptionBatchView {
  readonly id: string
  readonly requestKey: string
  readonly createdBy: string
  readonly amountFen: number
  readonly codeCount: number
  readonly redeemedCount: number
  readonly expiresAt: Date | null
  readonly disabledAt: Date | null
  readonly createdAt: Date
}

export type RedemptionBatchStatus = 'redeemed' | 'disabled' | 'expired' | 'partial' | 'active'

/** Status precedence is fixed so list filters cannot disagree with details. */
export function resolveRedemptionBatchStatus(input: {
  readonly codeCount: number
  readonly redeemedCount: number
  readonly disabledAt: Date | null
  readonly expiresAt: Date | null
  readonly now?: Date
}): RedemptionBatchStatus {
  if (input.redeemedCount >= input.codeCount) return 'redeemed'
  if (input.disabledAt) return 'disabled'
  if (input.expiresAt && input.expiresAt.getTime() <= (input.now ?? new Date()).getTime()) return 'expired'
  if (input.redeemedCount > 0) return 'partial'
  return 'active'
}

function toBatchView(batch: {
  id: string
  requestKey: string
  createdBy: string
  amountFen: number
  codeCount: number
  redeemedCount: number
  expiresAt: Date | null
  disabledAt: Date | null
  createdAt: Date
}): RedemptionBatchView {
  return {
    id: batch.id,
    requestKey: batch.requestKey,
    createdBy: batch.createdBy,
    amountFen: batch.amountFen,
    codeCount: batch.codeCount,
    redeemedCount: batch.redeemedCount,
    expiresAt: batch.expiresAt,
    disabledAt: batch.disabledAt,
    createdAt: batch.createdAt,
  }
}

function assertSameIssuance(
  batch: RedemptionBatchView,
  input: IssueRedemptionBatchInput,
): void {
  const sameExpiry = (batch.expiresAt?.getTime() ?? null) === (input.expiresAt?.getTime() ?? null)
  if (
    batch.amountFen !== input.amountFen
    || batch.codeCount !== input.count
    || !sameExpiry
  ) {
    throw new CommerceError('REDEMPTION_BATCH_CONFLICT', 409)
  }
}

export interface IssueRedemptionBatchInput {
  readonly amountFen: number
  readonly count: number
  readonly createdBy: string
  /** Stable per issuance request; API uses `Idempotency-Key`, CLI defaults to a UUID. */
  readonly requestKey: string
  readonly expiresAt?: Date
}

export interface IssueRedemptionBatchResult {
  readonly batch: RedemptionBatchView
  /** Present only on the first call; replays never re-expose bearer codes. */
  readonly codes: readonly string[] | null
  readonly replayed: boolean
}

function assertIssueInput(input: IssueRedemptionBatchInput): void {
  if (
    !Number.isSafeInteger(input.amountFen)
    || input.amountFen < 1
    || input.amountFen > MAX_AMOUNT_FEN
    || !Number.isSafeInteger(input.count)
    || input.count < 1
    || input.count > MAX_BATCH_SIZE
    || !input.createdBy.trim()
    || input.createdBy !== input.createdBy.trim()
    || input.createdBy.length > 191
    || !ISSUE_REQUEST_KEY.test(input.requestKey)
    || (input.expiresAt
      && (!Number.isFinite(input.expiresAt.getTime()) || input.expiresAt.getTime() <= Date.now()))
  ) {
    throw new CommerceError('REDEMPTION_ISSUE_INVALID', 400)
  }
}

/**
 * The only issuance entry point for the admin API and the operator CLI.
 *
 * A batch, its digests and the audit row commit together. Replaying the same
 * `(createdBy, requestKey)` returns the batch but never the raw codes, so a
 * lost one-time output requires disabling and re-issuing instead of widening
 * the bearer secret's lifetime.
 */
export async function issueRedemptionBatch(
  input: IssueRedemptionBatchInput,
): Promise<IssueRedemptionBatchResult> {
  assertIssueInput(input)
  await assertCommercialLedgerReady(prisma)

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.walletRedemptionBatch.findUnique({
        where: { createdBy_requestKey: { createdBy: input.createdBy, requestKey: input.requestKey } },
      })
      if (existing) {
        const view = toBatchView(existing)
        assertSameIssuance(view, input)
        return { batch: view, codes: null, replayed: true }
      }

      const batch = await tx.walletRedemptionBatch.create({
        data: {
          requestKey: input.requestKey,
          createdBy: input.createdBy,
          amountFen: input.amountFen,
          codeCount: input.count,
          expiresAt: input.expiresAt ?? null,
        },
      })
      const codes = Array.from({ length: input.count }, generateRawCode)
      await tx.walletRedemptionCode.createMany({
        data: codes.map((code) => ({
          codeHash: hashCode(code),
          batchId: batch.id,
          amountFen: input.amountFen,
          createdBy: input.createdBy,
          expiresAt: input.expiresAt ?? null,
        })),
      })
      await tx.adminAuditLog.create({
        data: {
          actorId: input.createdBy,
          action: 'redemption.batch.create',
          targetType: 'WalletRedemptionBatch',
          targetId: batch.id,
          detail: {
            amountFen: input.amountFen,
            codeCount: input.count,
            expiresAt: input.expiresAt?.toISOString() ?? null,
          },
        },
      })
      return { batch: toBatchView(batch), codes, replayed: false }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 30_000, timeout: 30_000 })
  } catch (error) {
    if (getPrismaErrorCode(error) !== 'P2002') throw error
    // A concurrent request won the unique `(createdBy, requestKey)` race. It
    // must have committed or this transaction could not have conflicted.
    const existing = await prisma.walletRedemptionBatch.findUnique({
      where: { createdBy_requestKey: { createdBy: input.createdBy, requestKey: input.requestKey } },
    })
    if (!existing) throw error
    const view = toBatchView(existing)
    assertSameIssuance(view, input)
    return { batch: view, codes: null, replayed: true }
  }
}

/** Lock the bearer code before the account; grant and mark-used commit together. */
export async function redeemAmount(userId: string, rawCode: string) {
  if (rawCode.length > 128) throw new CommerceError('REDEMPTION_CODE_INVALID', 400)
  const codeHash = hashCode(rawCode)
  return await prisma.$transaction(async (tx) => {
    await assertCommercialLedgerReady(tx)

    // Batch is the widest lock, so acquire it before the code and the account
    // to stay ordered with `disableRedemptionBatch()`.
    const located = await tx.walletRedemptionCode.findUnique({
      where: { codeHash },
      select: { id: true, batchId: true },
    })
    if (!located) throw new CommerceError('REDEMPTION_CODE_INVALID', 400)
    if (located.batchId) {
      const batchRows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM wallet_redemption_batches WHERE id = ${located.batchId} FOR UPDATE
      `
      if (!batchRows.length) throw new CommerceError('REDEMPTION_CODE_INVALID', 400)
      const batch = await tx.walletRedemptionBatch.findUniqueOrThrow({ where: { id: located.batchId } })
      if (batch.disabledAt) throw new CommerceError('REDEMPTION_CODE_DISABLED', 400)
      if (batch.expiresAt && batch.expiresAt.getTime() <= Date.now()) {
        throw new CommerceError('REDEMPTION_CODE_EXPIRED', 400)
      }
    }

    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM wallet_redemption_codes WHERE id = ${located.id} FOR UPDATE
    `
    if (!rows.length) throw new CommerceError('REDEMPTION_CODE_INVALID', 400)
    const code = await tx.walletRedemptionCode.findUniqueOrThrow({ where: { id: located.id } })
    if (code.redeemedAt) {
      if (code.redeemedBy !== userId) throw new CommerceError('REDEMPTION_CODE_USED', 409)
      return { status: 'already_redeemed' as const, amountFen: code.amountFen }
    }
    if (code.disabledAt) throw new CommerceError('REDEMPTION_CODE_DISABLED', 400)
    if (code.expiresAt && code.expiresAt.getTime() <= Date.now()) throw new CommerceError('REDEMPTION_CODE_EXPIRED', 400)
    await grantRedemptionAmountInTransaction(tx, { userId, amountFen: code.amountFen, codeId: code.id })
    await repayLlmDebtInTransaction(tx, userId, `redemption:${code.id}`)
    await tx.walletRedemptionCode.update({ where: { id: code.id }, data: { redeemedBy: userId, redeemedAt: new Date() } })
    if (code.batchId) {
      await tx.walletRedemptionBatch.update({
        where: { id: code.batchId },
        data: { redeemedCount: { increment: 1 } },
      })
    }
    return { status: 'redeemed' as const, amountFen: code.amountFen }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 30_000, timeout: 30_000 })
}

/** Disable a batch and its unused codes. Redeemed rows keep their evidence. */
export async function disableRedemptionBatch(input: {
  readonly batchId: string
  readonly actorId: string
}): Promise<{ readonly batch: RedemptionBatchView; readonly disabledCodeCount: number; readonly changed: boolean }> {
  if (!input.batchId.trim() || !input.actorId.trim()) {
    throw new CommerceError('REDEMPTION_ISSUE_INVALID', 400)
  }
  await assertCommercialLedgerReady(prisma)
  return await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM wallet_redemption_batches WHERE id = ${input.batchId} FOR UPDATE
    `
    if (!rows.length) throw new CommerceError('REDEMPTION_BATCH_NOT_FOUND', 404)
    const batch = await tx.walletRedemptionBatch.findUniqueOrThrow({ where: { id: input.batchId } })
    if (batch.disabledAt) {
      return { batch: toBatchView(batch), disabledCodeCount: 0, changed: false }
    }
    const now = new Date()
    const updated = await tx.walletRedemptionBatch.update({
      where: { id: batch.id },
      data: { disabledAt: now },
    })
    const disabledCodes = await tx.walletRedemptionCode.updateMany({
      where: { batchId: batch.id, redeemedAt: null, disabledAt: null },
      data: { disabledAt: now },
    })
    await tx.adminAuditLog.create({
      data: {
        actorId: input.actorId,
        action: 'redemption.batch.disable',
        targetType: 'WalletRedemptionBatch',
        targetId: batch.id,
        detail: { disabledCodeCount: disabledCodes.count },
      },
    })
    return { batch: toBatchView(updated), disabledCodeCount: disabledCodes.count, changed: true }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 30_000, timeout: 30_000 })
}
