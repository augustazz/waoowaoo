import { assertCommercialLedgerReady } from '@/lib/billing/storage-unit'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { consumeAvailableAmountInTransaction } from '@/lib/billing/ledger'
import { usableCredits } from '@/lib/billing/credit-pools'
import { llmUsageFactSchema } from '@/lib/billing/llm-usage'
import { recordUsageFact } from '@/lib/billing/reporting'
import { InsufficientBalanceError } from '@/lib/billing/errors'
import type { RealtimeLlmSettlementInput, RealtimeLlmSettlementResult } from '@/lib/edition/contracts/billing'
import { hashCanonicalJson } from '@/lib/operation-plan-contract/canonical-json'
import { CommerceError } from './errors'
import { finishLlmDebit, MICROFEN_PER_FEN, planLlmDebit } from './llm-meter'

const inputSchema = z.object({
  usageId: z.string().trim().min(1).max(191),
  projectId: z.string().trim().min(1).max(191),
  userId: z.string().trim().min(1).max(191),
  action: z.string().trim().min(1).max(191),
  usage: llmUsageFactSchema,
  exactRetailAmount: z.number().finite().nonnegative().max(2_147_483_647),
  pricingSource: z.enum(['openrouter_reported_cost', 'catalog_usage']),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).strict()

async function lockAccount(tx: Prisma.TransactionClient, userId: string) {
  await assertCommercialLedgerReady(tx)
  await tx.userBalance.upsert({ where: { userId }, create: { userId }, update: {} })
  await tx.$queryRaw`SELECT userId FROM user_balances WHERE userId = ${userId} FOR UPDATE`
  return await tx.llmBillingMeter.upsert({ where: { userId }, create: { userId }, update: {} })
}

export async function assertLlmSpendableBalance(userId: string): Promise<void> {
  const [balance, meter] = await Promise.all([
    prisma.userBalance.findUnique({ where: { userId } }),
    prisma.llmBillingMeter.findUnique({ where: { userId } }),
  ])
  const available = balance ? usableCredits({ rechargeCredits: balance.balance, subscriptionCredits: balance.subscriptionCredits, subscriptionExpiresAt: balance.subscriptionExpiresAt }, new Date()) : 0
  if ((meter?.outstandingMicrofen ?? BigInt(0)) > BigInt(0)
    || (available <= 0 && (meter?.prepaidMicrofen ?? BigInt(0)) <= BigInt(0))) {
    throw new InsufficientBalanceError(1, available)
  }
}

export async function enqueueRealtimeLlmUsage(inputValue: RealtimeLlmSettlementInput): Promise<string> {
  await assertCommercialLedgerReady(prisma)
  const parsed = inputSchema.safeParse(inputValue)
  if (!parsed.success) throw new CommerceError('LLM_USAGE_INVALID', 400)
  const input = parsed.data
  const retail = new Prisma.Decimal(input.exactRetailAmount.toString()).toDecimalPlaces(6)
  const retailMicrofen = BigInt(retail.mul(1_000_000).toFixed(0))
  const normalized = { ...input, exactRetailAmount: retail.toNumber() }
  const identityHash = hashCanonicalJson(normalized)
  const json = JSON.parse(JSON.stringify(normalized)) as Prisma.InputJsonValue
  if (JSON.stringify(json).length > 64 * 1024) throw new CommerceError('LLM_USAGE_INVALID', 400)
  await prisma.realtimeLlmSettlement.createMany({
    data: {
      usageId: input.usageId, userId: input.userId, projectId: input.projectId,
      action: input.action, model: input.usage.modelKey, identityHash,
      input: json, retailMicrofen,
    }, skipDuplicates: true,
  })
  const existing = await prisma.realtimeLlmSettlement.findUniqueOrThrow({ where: { usageId: input.usageId } })
  if (existing.identityHash !== identityHash) throw new CommerceError('LLM_USAGE_REPLAY_CONFLICT', 409)
  return input.usageId
}

export async function processRealtimeLlmUsage(usageId: string): Promise<RealtimeLlmSettlementResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const identity = await tx.realtimeLlmSettlement.findUniqueOrThrow({ where: { usageId }, select: { userId: true } })
      // Global order: account -> meter -> usage. Payment debt repayment uses the same order.
      const meter = await lockAccount(tx, identity.userId)
      const fact = await tx.realtimeLlmSettlement.findUniqueOrThrow({ where: { usageId } })
      const exactRetailAmount = new Prisma.Decimal(fact.retailMicrofen.toString()).div(1_000_000).toNumber()
      if (fact.status === 'settled') {
        return { status: 'already_settled', exactRetailAmount, chargedAmount: fact.chargedAmount, uncoveredMicrofen: fact.uncoveredMicrofen }
      }
      const input = inputSchema.parse(fact.input)
      const planned = planLlmDebit(fact.retailMicrofen, meter.prepaidMicrofen)
      const debit = await consumeAvailableAmountInTransaction(tx, {
        userId: fact.userId, requiredAmountFen: planned.requiredAmountFen, idempotencyKey: usageId,
        projectId: fact.projectId, action: fact.action, apiType: 'text', model: fact.model,
        quantity: input.usage.inputTokens + input.usage.outputTokens, unit: 'token',
        metadata: {
          actualInputTokens: input.usage.inputTokens, actualOutputTokens: input.usage.outputTokens,
          actualCachedInputTokens: input.usage.cachedInputTokens,
        },
      })
      const outcome = finishLlmDebit(fact.retailMicrofen, meter.prepaidMicrofen, debit.chargedAmount)
      await tx.llmBillingMeter.update({
        where: { userId: fact.userId }, data: {
          prepaidMicrofen: outcome.prepaidMicrofen,
          totalRetailMicrofen: { increment: fact.retailMicrofen },
          totalChargedFen: { increment: debit.chargedAmount },
          totalUncoveredMicrofen: { increment: outcome.uncoveredMicrofen },
          outstandingMicrofen: { increment: outcome.uncoveredMicrofen },
        },
      })
      // Virtual/deleted project usage remains durable in the financial inbox.
      const project = await tx.project.findFirst({ where: { id: fact.projectId, userId: fact.userId }, select: { id: true } })
      if (project) await recordUsageFact(tx, {
        usageId, userId: fact.userId, projectId: project.id, action: fact.action,
        apiType: 'text', model: fact.model, quantity: input.usage.inputTokens + input.usage.outputTokens,
        unit: 'token', cost: exactRetailAmount, chargedCredits: debit.chargedAmount,
        metadata: { ...input.usage, pricingSource: input.pricingSource },
      })
      await tx.realtimeLlmSettlement.update({
        where: { usageId }, data: { status: 'settled', chargedAmount: debit.chargedAmount, uncoveredMicrofen: outcome.uncoveredMicrofen, settledAt: new Date() },
      })
      return { status: 'settled', exactRetailAmount, chargedAmount: debit.chargedAmount, uncoveredMicrofen: outcome.uncoveredMicrofen }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted })
  } catch (error) {
    await prisma.realtimeLlmSettlement.updateMany({
      where: { usageId, status: 'pending' },
      data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + 60_000) },
    })
    throw error
  }
}

export async function settleRealtimeLlmUsage(input: RealtimeLlmSettlementInput): Promise<RealtimeLlmSettlementResult> {
  return await processRealtimeLlmUsage(await enqueueRealtimeLlmUsage(input))
}

/** Called after a funding grant, while holding the account lock in that transaction. */
export async function repayLlmDebtInTransaction(tx: Prisma.TransactionClient, userId: string, fundingIdentity: string): Promise<void> {
  const meter = await lockAccount(tx, userId)
  if (meter.outstandingMicrofen === BigInt(0)) return
  const planned = planLlmDebit(meter.outstandingMicrofen, meter.prepaidMicrofen)
  const debit = await consumeAvailableAmountInTransaction(tx, {
    userId, requiredAmountFen: planned.requiredAmountFen, idempotencyKey: `llm-debt:${fundingIdentity}`,
    projectId: 'system', action: 'llm.debt_repayment', apiType: 'text', model: 'llm-debt', quantity: 1, unit: 'call',
  })
  const funding = meter.prepaidMicrofen + BigInt(debit.chargedAmount) * MICROFEN_PER_FEN
  const outcome = finishLlmDebit(meter.outstandingMicrofen, meter.prepaidMicrofen, debit.chargedAmount)
  await tx.llmBillingMeter.update({
    where: { userId }, data: {
      outstandingMicrofen: outcome.uncoveredMicrofen,
      prepaidMicrofen: funding > meter.outstandingMicrofen ? funding - meter.outstandingMicrofen : BigInt(0),
      totalChargedFen: { increment: debit.chargedAmount },
    },
  })
}
