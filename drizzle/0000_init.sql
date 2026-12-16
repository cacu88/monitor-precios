CREATE TABLE `alerts_sent` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`listing_id` integer NOT NULL,
	`alert_type` text NOT NULL,
	`checked_on` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alerts_sent_uq` ON `alerts_sent` (`listing_id`,`alert_type`,`checked_on`);--> statement-breakpoint
CREATE TABLE `listings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`product_id` integer NOT NULL,
	`store` text NOT NULL,
	`ref` text NOT NULL,
	`page_url` text,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "listings_store_ck" CHECK("listings"."store" in ('disco', 'devoto', 'geant', 'eldorado', 'revoltijo'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `listings_product_store_uq` ON `listings` (`product_id`,`store`);--> statement-breakpoint
CREATE UNIQUE INDEX `listings_store_ref_uq` ON `listings` (`store`,`ref`);--> statement-breakpoint
CREATE TABLE `price_checks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`listing_id` integer NOT NULL,
	`checked_on` text NOT NULL,
	`checked_at` text NOT NULL,
	`ok` integer NOT NULL,
	`price_cents` integer,
	`currency` text,
	`stock` text,
	`adapter` text NOT NULL,
	`error` text,
	`detail` text,
	FOREIGN KEY (`listing_id`) REFERENCES `listings`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "price_checks_ok_ck" CHECK(("price_checks"."ok" = 1 and typeof("price_checks"."price_cents") = 'integer' and "price_checks"."price_cents" > 0 and "price_checks"."currency" is not null) or ("price_checks"."ok" = 0 and "price_checks"."error" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `price_checks_listing_day_uq` ON `price_checks` (`listing_id`,`checked_on`);--> statement-breakpoint
CREATE INDEX `price_checks_day_idx` ON `price_checks` (`checked_on`);--> statement-breakpoint
CREATE TABLE `products` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`ean` text,
	`my_price_cents` integer,
	`currency` text DEFAULT 'UYU' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')) NOT NULL,
	CONSTRAINT "products_price_ck" CHECK("products"."my_price_cents" is null or (typeof("products"."my_price_cents") = 'integer' and "products"."my_price_cents" > 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `products_ean_uq` ON `products` (`ean`);--> statement-breakpoint
CREATE TABLE `scrape_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`checked_on` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`ok_count` integer DEFAULT 0 NOT NULL,
	`fail_count` integer DEFAULT 0 NOT NULL,
	`trigger` text DEFAULT 'manual' NOT NULL
);
