CREATE TABLE `catalog` (
	`ref` text PRIMARY KEY NOT NULL,
	`compact` text NOT NULL,
	`in_disco` integer DEFAULT false NOT NULL,
	`in_devoto` integer DEFAULT false NOT NULL,
	`in_geant` integer DEFAULT false NOT NULL,
	`seen_on` text NOT NULL
);
