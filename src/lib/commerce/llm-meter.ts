export const MICROFEN_PER_FEN = BigInt(1_000_000)

/** Integer-only prepaid carry: rounding happens across calls, not per call. */
export function planLlmDebit(retailMicrofen: bigint, prepaidMicrofen: bigint) {
  if (retailMicrofen < BigInt(0) || prepaidMicrofen < BigInt(0)) throw new RangeError('negative microfen')
  const needed = retailMicrofen > prepaidMicrofen ? retailMicrofen - prepaidMicrofen : BigInt(0)
  const required = (needed + MICROFEN_PER_FEN - BigInt(1)) / MICROFEN_PER_FEN
  if (required > BigInt(2_147_483_647)) throw new RangeError('fen debit exceeds database range')
  return { requiredAmountFen: Number(required) }
}

export function finishLlmDebit(retailMicrofen: bigint, prepaidMicrofen: bigint, chargedAmount: number) {
  if (!Number.isSafeInteger(chargedAmount) || chargedAmount < 0) throw new RangeError('invalid charged fen')
  const funding = prepaidMicrofen + BigInt(chargedAmount) * MICROFEN_PER_FEN
  return {
    prepaidMicrofen: funding > retailMicrofen ? funding - retailMicrofen : BigInt(0),
    uncoveredMicrofen: retailMicrofen > funding ? retailMicrofen - funding : BigInt(0),
  }
}
