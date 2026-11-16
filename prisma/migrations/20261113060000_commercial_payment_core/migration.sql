-- AlterTable
ALTER TABLE `llm_billing_meters` ADD COLUMN `outstandingMicrocredits` BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `payment_orders` (
    `id` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `requestKey` VARCHAR(128) NOT NULL,
    `productId` VARCHAR(64) NOT NULL,
    `productVersion` VARCHAR(32) NOT NULL,
    `amountFen` INTEGER NOT NULL,
    `credits` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `provider` VARCHAR(32) NOT NULL,
    `merchantId` VARCHAR(64) NOT NULL,
    `appId` VARCHAR(64) NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `providerTransactionId` VARCHAR(64) NULL,
    `codeUrl` TEXT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `paidAt` DATETIME(3) NULL,
    `grantedAt` DATETIME(3) NULL,
    `nextCheckAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `checkAttempts` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `payment_orders_providerTransactionId_key`(`providerTransactionId`),
    INDEX `payment_orders_status_nextCheckAt_idx`(`status`, `nextCheckAt`),
    INDEX `payment_orders_userId_createdAt_idx`(`userId`, `createdAt`),
    UNIQUE INDEX `payment_orders_userId_requestKey_key`(`userId`, `requestKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payment_events` (
    `id` VARCHAR(191) NOT NULL,
    `provider` VARCHAR(32) NOT NULL,
    `eventId` VARCHAR(128) NOT NULL,
    `orderId` VARCHAR(32) NOT NULL,
    `providerTransactionId` VARCHAR(64) NOT NULL,
    `merchantId` VARCHAR(64) NOT NULL,
    `appId` VARCHAR(64) NOT NULL,
    `amountFen` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL,
    `paidAt` DATETIME(3) NOT NULL,
    `payloadHash` VARCHAR(64) NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `failureCode` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `processedAt` DATETIME(3) NULL,

    INDEX `payment_events_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    INDEX `payment_events_orderId_idx`(`orderId`),
    UNIQUE INDEX `payment_events_provider_eventId_key`(`provider`, `eventId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `credit_lots` (
    `id` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `credits` INTEGER NOT NULL,
    `amountFen` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `credit_lots_orderId_key`(`orderId`),
    INDEX `credit_lots_userId_createdAt_idx`(`userId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `realtime_llm_settlements` (
    `usageId` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `projectId` VARCHAR(191) NOT NULL,
    `action` VARCHAR(191) NOT NULL,
    `model` VARCHAR(191) NOT NULL,
    `identityHash` VARCHAR(64) NOT NULL,
    `input` JSON NOT NULL,
    `retailMicrocredits` BIGINT NOT NULL,
    `chargedCredits` INTEGER NOT NULL DEFAULT 0,
    `uncoveredMicrocredits` BIGINT NOT NULL DEFAULT 0,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `settledAt` DATETIME(3) NULL,

    INDEX `realtime_llm_settlements_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    INDEX `realtime_llm_settlements_userId_createdAt_idx`(`userId`, `createdAt`),
    PRIMARY KEY (`usageId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

