CREATE TABLE `customer_addresses` (
	`owner_id` text NOT NULL,
	`customer_user_id` text NOT NULL,
	`first_name` text NOT NULL,
	`last_name` text NOT NULL,
	`destination` text NOT NULL,
	`address` text NOT NULL,
	`apartment` text DEFAULT '' NOT NULL,
	`city` text NOT NULL,
	`region` text DEFAULT '' NOT NULL,
	`postal` text NOT NULL,
	`phone` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `customer_user_id`)
);
--> statement-breakpoint
ALTER TABLE `after_sales` ADD `provider_refund_id` text;--> statement-breakpoint
ALTER TABLE `after_sales` ADD `refund_provider` text;--> statement-breakpoint
ALTER TABLE `after_sales` ADD `refunded_at` text;
