CREATE TABLE `promos` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`store` text NOT NULL,
	`percent` integer NOT NULL,
	`days` text NOT NULL,
	`payment` text NOT NULL,
	`cap_cents` integer,
	`until` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	CONSTRAINT "promos_percent_ck" CHECK("promos"."percent" between 1 and 90)
);
--> statement-breakpoint
CREATE INDEX `promos_store_idx` ON `promos` (`store`);