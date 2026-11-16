CREATE TABLE IF NOT EXISTS `apply_queue` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`document_version_id` integer,
	`source_key` text NOT NULL,
	`mode` text DEFAULT 'review_first' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`dry_run` integer DEFAULT 0 NOT NULL,
	`priority` integer DEFAULT 50 NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`next_run_at` text NOT NULL,
	`last_error` text,
	`human_prompt` text,
	`pending_question_json` text,
	`answered_questions_json` text DEFAULT '[]' NOT NULL,
	`filled_fields_json` text DEFAULT '{}' NOT NULL,
	`screenshots_json` text DEFAULT '[]' NOT NULL,
	`email_preview_json` text,
	`strategy_used` text,
	`company_role_key` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`completed_at` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_version_id`) REFERENCES `document_versions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `apply_queue_status_next_idx` ON `apply_queue` (`status`, `next_run_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `apply_queue_company_role_idx` ON `apply_queue` (`company_role_key`);
