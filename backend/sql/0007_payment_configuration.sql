CREATE TABLE `payment_sandbox_tests` (
	`owner_id` text NOT NULL,
	`provider` text NOT NULL,
	`reference` text NOT NULL,
	`provider_session_id` text,
	`state` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `provider`),
	CONSTRAINT "payment_sandbox_provider" CHECK("payment_sandbox_tests"."provider" IN ('stripe', 'paypal', 'airwallex')),
	CONSTRAINT "payment_sandbox_state" CHECK("payment_sandbox_tests"."state" IN ('creating', 'waiting', 'passed', 'closed'))
);
--> statement-breakpoint
CREATE TABLE `payment_settings` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`settings_json` text NOT NULL,
	`version` integer NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "payment_settings_valid_json" CHECK(json_valid("payment_settings"."settings_json")),
	CONSTRAINT "payment_settings_version" CHECK("payment_settings"."version" >= 1)
);
