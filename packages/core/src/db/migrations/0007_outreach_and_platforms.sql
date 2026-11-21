CREATE TABLE IF NOT EXISTS `platform_connections` (
	`platform` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`login_url` text NOT NULL,
	`connected` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'needs_login' NOT NULL,
	`account_hint` text DEFAULT '' NOT NULL,
	`last_connected_at` text,
	`last_checked_at` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `founder_outreach` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer,
	`company` text NOT NULL,
	`startup_tag` text DEFAULT 'Startup Hiring' NOT NULL,
	`yc_batch` text DEFAULT '' NOT NULL,
	`role_title` text NOT NULL,
	`job_url` text DEFAULT '' NOT NULL,
	`location` text DEFAULT '' NOT NULL,
	`is_actively_hiring` integer DEFAULT 1 NOT NULL,
	`verified_source` text DEFAULT '' NOT NULL,
	`founder_name` text DEFAULT 'Founding Team / Hiring Lead' NOT NULL,
	`founder_title` text DEFAULT 'Founder / Hiring Lead' NOT NULL,
	`founder_linkedin_url` text DEFAULT '' NOT NULL,
	`founder_email` text DEFAULT '' NOT NULL,
	`linkedin_connection_note` text DEFAULT '' NOT NULL,
	`linkedin_message` text DEFAULT '' NOT NULL,
	`email_subject` text DEFAULT '' NOT NULL,
	`email_body` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`sent_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `founder_outreach_company_role_idx` ON `founder_outreach` (`company`, `role_title`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `founder_outreach_status_idx` ON `founder_outreach` (`status`);
