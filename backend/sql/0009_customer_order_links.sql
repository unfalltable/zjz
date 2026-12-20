ALTER TABLE `orders` ADD `customer_user_id` text;--> statement-breakpoint
CREATE INDEX `idx_orders_owner_customer_user` ON `orders` (`owner_id`,`customer_user_id`,`created_at`);
