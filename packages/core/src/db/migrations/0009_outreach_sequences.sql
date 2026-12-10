CREATE TABLE `outreach_contacts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`company` text NOT NULL,
	`company_url` text DEFAULT '' NOT NULL,
	`waas_company_url` text DEFAULT '' NOT NULL,
	`founder_name` text DEFAULT '' NOT NULL,
	`founder_title` text DEFAULT '' NOT NULL,
	`linkedin_url` text DEFAULT '' NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`email_source_url` text DEFAULT '' NOT NULL,
	`email_confidence` real DEFAULT 0 NOT NULL,
	`discovered_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `outreach_contacts_company_idx` ON `outreach_contacts` (`company`);--> statement-breakpoint
CREATE TABLE `outreach_sequences` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer,
	`contact_id` integer,
	`company` text NOT NULL,
	`company_normalized` text NOT NULL,
	`role_title` text NOT NULL,
	`company_role_key` text NOT NULL,
	`job_url` text DEFAULT '' NOT NULL,
	`mode` text DEFAULT 'assisted' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`stop_reason` text,
	`replied_at` text,
	`followup_channel` text,
	`followup_scheduled_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`contact_id`) REFERENCES `outreach_contacts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `outreach_sequences_status_idx` ON `outreach_sequences` (`status`);--> statement-breakpoint
CREATE INDEX `outreach_sequences_company_role_idx` ON `outreach_sequences` (`company_role_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `outreach_sequences_active_company_uidx` ON `outreach_sequences` (`company_normalized`) WHERE "outreach_sequences"."status" IN ('active', 'paused', 'needs_human');--> statement-breakpoint
CREATE TABLE `outreach_touches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sequence_id` integer NOT NULL,
	`step_order` integer NOT NULL,
	`channel` text NOT NULL,
	`is_followup` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'planned' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`max_chars` integer,
	`scheduled_at` text NOT NULL,
	`sent_at` text,
	`idempotency_key` text NOT NULL,
	`external_message_id` text,
	`screenshot_path` text,
	`skip_reason` text,
	`error_message` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`sequence_id`) REFERENCES `outreach_sequences`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outreach_touches_idempotency_key_unique` ON `outreach_touches` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `outreach_touches_seq_idx` ON `outreach_touches` (`sequence_id`,`step_order`);--> statement-breakpoint
CREATE INDEX `outreach_touches_due_idx` ON `outreach_touches` (`status`,`scheduled_at`);--> statement-breakpoint
CREATE INDEX `outreach_touches_channel_sent_idx` ON `outreach_touches` (`channel`,`status`,`sent_at`);