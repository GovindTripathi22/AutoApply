ALTER TABLE `autopilot_state` ADD COLUMN `last_attempted_job_id` integer;
--> statement-breakpoint
ALTER TABLE `autopilot_state` ADD COLUMN `last_attempt_started_at` text;
--> statement-breakpoint
ALTER TABLE `autopilot_state` ADD COLUMN `run_id` text;
