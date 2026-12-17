CREATE TABLE `stripe_checkout_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`order_id` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`session_id` text,
	`state` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "stripe_checkout_amount" CHECK("stripe_checkout_attempts"."amount_cents" BETWEEN 50 AND 99999999),
	CONSTRAINT "stripe_checkout_state" CHECK("stripe_checkout_attempts"."state" IN ('creating','open','paid','expired'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_stripe_checkout_session` ON `stripe_checkout_attempts` (`session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_stripe_checkout_active_order` ON `stripe_checkout_attempts` (`owner_id`,`order_id`) WHERE "stripe_checkout_attempts"."state" IN ('creating','open');