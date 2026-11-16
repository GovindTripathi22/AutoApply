ALTER TABLE `user_profile` ADD `links_json` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `user_profile` ADD `certifications_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `user_profile` ADD `achievements_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `user_profile` ADD `languages_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `user_profile` ADD `preferences_json` text DEFAULT '{}' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `one_line_summary` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `detailed_description` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `problem` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `solution` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `domain_tags_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `github_url` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `demo_url` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `featured` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `source_type` text DEFAULT 'manual' NOT NULL;
--> statement-breakpoint
ALTER TABLE `projects` ADD `updated_at` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `skills` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`category` text DEFAULT 'Other' NOT NULL,
	`years` real DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_skills_name_lower` ON `skills` (lower(`name`));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `embeddings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` integer NOT NULL,
	`source_text` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`dimensions` integer NOT NULL,
	`vector_json` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_embeddings_entity` ON `embeddings` (`entity_type`, `entity_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `answer_bank` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`question` text NOT NULL,
	`category` text DEFAULT 'custom' NOT NULL,
	`answer` text NOT NULL,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`usage_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
