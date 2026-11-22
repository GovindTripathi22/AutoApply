CREATE TABLE IF NOT EXISTS `users` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `email` text NOT NULL UNIQUE,
  `full_name` text NOT NULL,
  `password_hash` text NOT NULL,
  `password_salt` text NOT NULL,
  `recovery_hash` text NOT NULL,
  `recovery_salt` text NOT NULL,
  `role` text DEFAULT 'member' NOT NULL,
  `last_login_at` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `auth_sessions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `user_id` integer NOT NULL REFERENCES `users`(`id`) ON DELETE cascade,
  `token_hash` text NOT NULL UNIQUE,
  `expires_at` text NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `saved_jobs` (
  `job_id` integer PRIMARY KEY NOT NULL REFERENCES `jobs`(`id`) ON DELETE cascade,
  `note` text DEFAULT '' NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `app_notifications` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `kind` text DEFAULT 'info' NOT NULL,
  `title` text NOT NULL,
  `message` text NOT NULL,
  `target_section` text DEFAULT 'dashboard' NOT NULL,
  `read` integer DEFAULT 0 NOT NULL,
  `created_at` text NOT NULL
);
