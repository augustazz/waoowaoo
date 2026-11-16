-- Commercial-only per-user Assistant override, used by the admin console.
-- One row per user; absence means "inherit PLATFORM_DEFAULT_ASSISTANT_MODEL".
CREATE TABLE `user_model_policies` (
    `userId` VARCHAR(191) NOT NULL,
    `assistantModelKey` VARCHAR(191) NOT NULL,
    `updatedBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `user_model_policies`
    ADD CONSTRAINT `user_model_policies_userId_fkey`
    FOREIGN KEY (`userId`) REFERENCES `user`(`id`)
    ON DELETE CASCADE ON UPDATE CASCADE;
