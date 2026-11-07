CREATE TABLE `comparison_results` (
	`id` text PRIMARY KEY NOT NULL,
	`comparison_id` text NOT NULL,
	`position` integer NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`error` text,
	`note` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`started_at` integer,
	`first_token_at` integer,
	`ended_at` integer,
	FOREIGN KEY (`comparison_id`) REFERENCES `comparisons`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `comparisons` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`prompt` text NOT NULL,
	`system_prompt` text DEFAULT '' NOT NULL,
	`attachments` text DEFAULT '[]' NOT NULL,
	`project_id` text,
	`assistant_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`assistant_id`) REFERENCES `assistants`(`id`) ON UPDATE no action ON DELETE set null
);
