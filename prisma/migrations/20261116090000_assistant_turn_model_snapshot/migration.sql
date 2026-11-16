-- Freeze the Assistant model at Turn admission. Admin policy changes take
-- effect on the next Turn instead of breaking an active sampling request.
ALTER TABLE `project_agent_turns`
    ADD COLUMN `assistantModelKey` VARCHAR(191) NULL;

CREATE INDEX `project_agent_turns_assistantModelKey_idx`
    ON `project_agent_turns`(`assistantModelKey`);
