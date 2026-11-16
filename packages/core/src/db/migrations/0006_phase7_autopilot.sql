CREATE TABLE IF NOT EXISTS `autopilot_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'idle' NOT NULL,
	`last_heartbeat_at` text,
	`last_cycle_at` text,
	`paused_reason` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `autopilot_tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer,
	`stage` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`next_run_at` text NOT NULL,
	`last_error` text,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`result_json` text DEFAULT '{}' NOT NULL,
	`started_at` text,
	`completed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `autopilot_tasks_status_idx` ON `autopilot_tasks` (`status`, `next_run_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `autopilot_tasks_job_stage_idx` ON `autopilot_tasks` (`job_id`, `stage`);
