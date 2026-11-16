CREATE TABLE IF NOT EXISTS `document_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`job_id` integer NOT NULL,
	`version_number` integer NOT NULL,
	`template_id` text DEFAULT 'classic-ats' NOT NULL,
	`resume_json` text NOT NULL,
	`resume_html` text NOT NULL,
	`resume_text` text NOT NULL,
	`resume_pdf_path` text DEFAULT '' NOT NULL,
	`cover_letter_text` text NOT NULL,
	`cover_letter_html` text NOT NULL,
	`cover_letter_pdf_path` text DEFAULT '' NOT NULL,
	`company_about_context` text DEFAULT '' NOT NULL,
	`ats_score` real DEFAULT 0 NOT NULL,
	`ats_report_json` text NOT NULL,
	`truthfulness_json` text NOT NULL,
	`iterations_run` integer DEFAULT 1 NOT NULL,
	`approved` integer DEFAULT 0 NOT NULL,
	`edited_manually` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_document_versions_job` ON `document_versions` (`job_id`, `version_number`);
