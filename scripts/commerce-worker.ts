import { setTimeout as delay } from 'node:timers/promises'
import { prisma } from '../src/lib/prisma'
import { recoverCommerce } from '../src/lib/commerce/recovery'
import { readDeploymentEdition } from '../src/lib/deployment/edition'
import { getBillingModeSync } from '../src/lib/billing/mode'

async function main() {
  if (readDeploymentEdition() !== 'commercial' || getBillingModeSync() !== 'ENFORCE') {
    throw new Error('Commerce recovery requires the commercial edition with enforced billing')
  }
  const once = process.argv.includes('--once')
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  process.once('SIGTERM', () => stop.abort())
  do {
    const counts = await recoverCommerce()
    process.stdout.write(`${JSON.stringify({ event: 'commerce.recovery', ...counts })}\n`)
    if (once) { if (counts.failed) process.exitCode = 1; break }
    try { await delay(10_000, undefined, { signal: stop.signal }) } catch { break }
  } while (!stop.signal.aborted)
}

void main().catch(() => {
  process.stderr.write('Commerce recovery failed; check database and payment configuration.\n')
  process.exitCode = 1
}).finally(async () => { await prisma.$disconnect() })
