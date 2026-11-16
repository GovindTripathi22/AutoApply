ALTER TABLE `jobs` ADD `job_hash` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `canonical_url` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `remote_flag` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `requirements_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `salary` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `salary_min` real;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `salary_max` real;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `salary_currency` text DEFAULT 'USD' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `posted_at` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `apply_url` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `apply_method` text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `apply_email` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `is_new` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `hard_filter_passed` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `hard_filter_reasons_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `duplicate_of_hash` text;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `last_checked_at` text;
--> statement-breakpoint
ALTER TABLE `jobs` ADD `raw_json` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_jobs_hash` ON `jobs` (`job_hash`) WHERE `job_hash` != '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_jobs_status` ON `jobs` (`status`, `discovered_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `company_watchlists` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company_name` text NOT NULL,
	`ats_type` text NOT NULL,
	`slug` text NOT NULL,
	`careers_url` text DEFAULT '' NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`etag` text,
	`last_modified` text,
	`last_synced_at` text,
	`jobs_found` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_company_watchlists_ats_slug` ON `company_watchlists` (`ats_type`, `slug`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `career_watchers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`label` text NOT NULL,
	`url` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`last_snapshot_hash` text DEFAULT '' NOT NULL,
	`last_snapshot_json` text DEFAULT '{}' NOT NULL,
	`last_synced_at` text,
	`jobs_found` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_career_watchers_url` ON `career_watchers` (`url`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `connector_states` (
	`id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`etag` text,
	`last_modified` text,
	`last_run_at` text,
	`next_run_at` text,
	`last_status` text DEFAULT 'idle' NOT NULL,
	`last_message` text DEFAULT '' NOT NULL,
	`jobs_found_last_run` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `job_matches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`score` real NOT NULL,
	`breakdown_json` text NOT NULL,
	`extracted_requirements_json` text NOT NULL,
	`matched_skills_json` text DEFAULT '[]' NOT NULL,
	`missing_skills_json` text DEFAULT '[]' NOT NULL,
	`red_flags_json` text DEFAULT '[]' NOT NULL,
	`hard_fail_reasons_json` text DEFAULT '[]' NOT NULL,
	`eligibility_decision` text NOT NULL,
	`selected_projects_json` text DEFAULT '[]' NOT NULL,
	`profile_updated_at` text NOT NULL,
	`scored_at` text NOT NULL,
	`stale` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_job_matches_job_id` ON `job_matches` (`job_id`);
