CREATE TABLE `assistant_skills` (
	`assistant_id` text NOT NULL,
	`skill_id` text NOT NULL,
	PRIMARY KEY(`assistant_id`, `skill_id`),
	FOREIGN KEY (`assistant_id`) REFERENCES `assistants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `assistants` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`provider` text,
	`model` text,
	`allowed_tools` text DEFAULT '[]' NOT NULL,
	`project_access` text DEFAULT 'instructions' NOT NULL,
	`scope` text NOT NULL,
	`project_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `skills` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`resources` text DEFAULT '{}' NOT NULL,
	`scope` text NOT NULL,
	`project_id` text,
	`enabled` integer DEFAULT true NOT NULL,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `conversations` ADD `assistant_id` text REFERENCES assistants(id);--> statement-breakpoint
ALTER TABLE `run_steps` ADD `assistant_id` text;--> statement-breakpoint
ALTER TABLE `workflow_steps` ADD `assistant_id` text REFERENCES assistants(id);