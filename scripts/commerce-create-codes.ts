import { parseArgs } from 'node:util'
import { parseCnyToFen, formatCny } from '../src/lib/billing/currency'
import { prisma } from '../src/lib/prisma'
import { runCliIssuance } from '../src/lib/commerce/cli-issuance'

async function main() {
  const { values } = parseArgs({ options: {
    amount: { type: 'string' }, count: { type: 'string', default: '1' },
    'expires-at': { type: 'string' }, issuer: { type: 'string' },
    'request-key': { type: 'string' },
  }, strict: true })
  if (process.env.DEPLOYMENT_EDITION !== 'commercial') throw new Error('Commercial edition required')
  const amountFen = parseCnyToFen(values.amount || '')
  const issued = await runCliIssuance({
    amountFen,
    count: Number(values.count),
    issuer: values.issuer ?? '',
    ...(values['request-key'] ? { requestKey: values['request-key'] } : {}),
    ...(values['expires-at'] ? { expiresAt: new Date(values['expires-at']) } : {}),
  })
  // Explicit one-time operator output; never run this command in application logs.
  process.stdout.write(JSON.stringify({
    amount: formatCny(amountFen),
    batchId: issued.batchId,
    replayed: issued.replayed,
    codes: issued.codes,
  }, null, 2) + '\n')
}
main().catch((error) => {
  const reason = error instanceof Error ? error.message : 'unknown error'
  process.stderr.write(`Issuance failed (${reason}). Check database access, CNY amount with up to two decimals (0.01–100000.00), count (max 100), issuer, expires-at and request-key.\n`)
  process.exitCode = 1
}).finally(async () => {
  await prisma.$disconnect()
})
