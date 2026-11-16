ALTER TABLE `applications` ADD `external_thread_id` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `inbox_emails` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`external_message_id` text NOT NULL,
	`thread_id` text,
	`provider` text DEFAULT 'manual' NOT NULL,
	`application_id` integer,
	`job_id` integer,
	`link_confidence` real DEFAULT 0 NOT NULL,
	`link_reason` text,
	`from_name` text DEFAULT '' NOT NULL,
	`from_email` text NOT NULL,
	`from_domain` text DEFAULT '' NOT NULL,
	`to_email` text DEFAULT '' NOT NULL,
	`subject` text NOT NULL,
	`snippet` text DEFAULT '' NOT NULL,
	`body_text` text NOT NULL,
	`classification` text DEFAULT 'other' NOT NULL,
	`classification_confidence` real DEFAULT 0 NOT NULL,
	`extracted_details_json` text DEFAULT '{}' NOT NULL,
	`suggested_reply_subject` text,
	`suggested_reply_body` text,
	`is_scheduling_confirmation` integer DEFAULT 0 NOT NULL,
	`reply_status` text DEFAULT 'none' NOT NULL,
	`ics_content` text,
	`calendar_event_id` text,
	`calendar_event_link` text,
	`received_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `inbox_emails_external_msg_uidx` ON `inbox_emails` (`external_message_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `inbox_emails_app_idx` ON `inbox_emails` (`application_id`, `received_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `application_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`application_id` integer NOT NULL,
	`job_id` integer NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`from_status` text,
	`to_status` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`application_id`) REFERENCES `applications`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `application_events_app_idx` ON `application_events` (`application_id`, `created_at`);
