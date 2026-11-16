-- Batch-native redemption issuance. CLI and the admin API both write through
-- `issueRedemptionBatch()` so every new code has a batch and an audit trail.
CREATE TABLE `wallet_redemption_batches` (
    `id` VARCHAR(191) NOT NULL,
    `requestKey` VARCHAR(128) NOT NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `amountFen` INTEGER NOT NULL,
    `codeCount` INTEGER NOT NULL,
    `redeemedCount` INTEGER NOT NULL DEFAULT 0,
    `expiresAt` DATETIME(3) NULL,
    `disabledAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `wallet_redemption_batches_createdBy_requestKey_key`(`createdBy`, `requestKey`),
    INDEX `wallet_redemption_batches_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `wallet_redemption_codes`
    ADD COLUMN `batchId` VARCHAR(191) NULL;

CREATE INDEX `wallet_redemption_codes_batchId_idx`
    ON `wallet_redemption_codes`(`batchId`);

ALTER TABLE `wallet_redemption_codes`
    ADD CONSTRAINT `wallet_redemption_codes_batchId_fkey`
    FOREIGN KEY (`batchId`) REFERENCES `wallet_redemption_batches`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE `admin_audit_logs` (
    `id` VARCHAR(191) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `action` VARCHAR(64) NOT NULL,
    `targetType` VARCHAR(32) NOT NULL,
    `targetId` VARCHAR(191) NOT NULL,
    `result` VARCHAR(16) NOT NULL DEFAULT 'success',
    `detail` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `admin_audit_logs_actorId_createdAt_idx`(`actorId`, `createdAt`),
    INDEX `admin_audit_logs_targetType_targetId_idx`(`targetType`, `targetId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
