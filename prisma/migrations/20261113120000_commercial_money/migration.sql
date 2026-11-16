-- Structural migration only. Commercial writers fail closed until the
-- one-time commerce:migrate-money conversion completes under maintenance.
CREATE TABLE `billing_storage_versions` (
  `id` VARCHAR(32) NOT NULL,
  `unit` VARCHAR(32) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
INSERT INTO `billing_storage_versions` (`id`, `unit`) VALUES ('commercial', 'LEGACY_CREDITS');

ALTER TABLE `payment_orders` DROP COLUMN `credits`;
ALTER TABLE `credit_lots` DROP COLUMN `credits`;
RENAME TABLE `credit_lots` TO `wallet_funding_lots`;
RENAME TABLE `credit_redemption_codes` TO `wallet_redemption_codes`;
ALTER TABLE `wallet_redemption_codes` CHANGE `credits` `amountFen` INTEGER NOT NULL;
-- Keep Prisma's index naming in sync after the table rename.
ALTER TABLE `wallet_funding_lots`
  RENAME INDEX `credit_lots_orderId_key` TO `wallet_funding_lots_orderId_key`,
  RENAME INDEX `credit_lots_userId_createdAt_idx` TO `wallet_funding_lots_userId_createdAt_idx`;
ALTER TABLE `wallet_redemption_codes`
  RENAME INDEX `credit_redemption_codes_codeHash_key` TO `wallet_redemption_codes_codeHash_key`,
  RENAME INDEX `credit_redemption_codes_redeemedBy_idx` TO `wallet_redemption_codes_redeemedBy_idx`;

ALTER TABLE `llm_billing_meters`
  CHANGE `prepaidMicrocredits` `prepaidMicrofen` BIGINT NOT NULL DEFAULT 0,
  CHANGE `totalRetailMicrocredits` `totalRetailMicrofen` BIGINT NOT NULL DEFAULT 0,
  CHANGE `totalChargedCredits` `totalChargedFen` INTEGER NOT NULL DEFAULT 0,
  CHANGE `totalUncoveredMicrocredits` `totalUncoveredMicrofen` BIGINT NOT NULL DEFAULT 0,
  CHANGE `outstandingMicrocredits` `outstandingMicrofen` BIGINT NOT NULL DEFAULT 0;
ALTER TABLE `realtime_llm_settlements`
  CHANGE `retailMicrocredits` `retailMicrofen` BIGINT NOT NULL,
  CHANGE `chargedCredits` `chargedAmount` INTEGER NOT NULL DEFAULT 0,
  CHANGE `uncoveredMicrocredits` `uncoveredMicrofen` BIGINT NOT NULL DEFAULT 0;
