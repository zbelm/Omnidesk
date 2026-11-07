CREATE TABLE `agent_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` text NOT NULL,
	`seq` integer NOT NULL,
	`at` integer NOT NULL,
	`type` text NOT NULL,
	`data` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `agent_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`agent` text NOT NULL,
	`mode` text NOT NULL,
	`project_id` text,
	`cwd` text NOT NULL,
	`permission` text NOT NULL,
	`task` text DEFAULT '' NOT NULL,
	`model` text,
	`status` text NOT NULL,
	`external_id` text,
	`command` text DEFAULT '' NOT NULL,
	`parent_id` text,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`exit_code` integer,
	`error` text,
	`result_text` text,
	`cost_usd` real,
	`input_tokens` integer,
	`output_tokens` integer,
	`changes` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
