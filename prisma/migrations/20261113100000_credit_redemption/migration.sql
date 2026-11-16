-- CreateTable
CREATE TABLE `credit_redemption_codes` (
    `id` VARCHAR(191) NOT NULL,
    `codeHash` CHAR(64) NOT NULL,
    `credits` INTEGER NOT NULL,
    `expiresAt` DATETIME(3) NULL,
    `disabledAt` DATETIME(3) NULL,
    `redeemedBy` VARCHAR(191) NULL,
    `redeemedAt` DATETIME(3) NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `credit_redemption_codes_codeHash_key`(`codeHash`),
    INDEX `credit_redemption_codes_redeemedBy_idx`(`redeemedBy`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

