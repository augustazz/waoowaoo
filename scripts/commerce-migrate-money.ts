import { prisma } from '../src/lib/prisma'
import { migrateCommercialMoney } from '../src/lib/commerce/migrate-money'

migrateCommercialMoney().then((status) => {
  process.stdout.write(`Commercial ledger: ${status}; unit=CNY_FEN\n`)
}).catch((error: unknown) => {
  process.stderr.write(`Commercial money migration failed: ${error instanceof Error ? error.message : 'unknown failure'}\n`)
  process.exitCode = 1
}).finally(async () => { await prisma.$disconnect() })
