ALTER TABLE `alerts_sent` ADD `payload` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `alerts_sent` ADD `sent_at` text;--> statement-breakpoint
CREATE INDEX `alerts_sent_pending_idx` ON `alerts_sent` (`sent_at`,`checked_on`);