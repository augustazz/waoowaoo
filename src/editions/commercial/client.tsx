'use client'

import type { EditionClientContract } from '@/lib/edition/contracts/client'
import { editionClient as selfHosted } from '@/editions/self-hosted/client'
import { ProfileOverviewSection, ProfileBillingSection, ProfileWalletSection } from './ProfileBilling'

export const editionClient = { ...selfHosted, ProfileOverviewSection, ProfileBillingSection, ProfileWalletSection } satisfies EditionClientContract
