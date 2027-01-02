CREATE TABLE IF NOT EXISTS `apply_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`queue_item_id` integer,
	`job_id` integer NOT NULL,
	`attempt_no` integer NOT NULL,
	`strategy` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`duration_ms` integer DEFAULT 0 NOT NULL,
	`fields_found` integer DEFAULT 0 NOT NULL,
	`fields_filled` integer DEFAULT 0 NOT NULL,
	`fields_failed_json` text DEFAULT '[]' NOT NULL,
	`confirmation_json` text,
	`screenshot_ids_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`queue_item_id`) REFERENCES `apply_queue`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `apply_attempts_job_idx` ON `apply_attempts` (`job_id`,`attempt_no`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `apply_attempts_queue_idx` ON `apply_attempts` (`queue_item_id`);
