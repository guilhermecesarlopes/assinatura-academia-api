CREATE TYPE "public"."bank_account_type" AS ENUM('checking', 'savings');--> statement-breakpoint
CREATE TABLE "gym_payout_accounts" (
	"gym_id" uuid PRIMARY KEY NOT NULL,
	"holder_name" text NOT NULL,
	"holder_document" text NOT NULL,
	"bank_code" text NOT NULL,
	"branch" text NOT NULL,
	"account" text NOT NULL,
	"account_digit" text NOT NULL,
	"type" "bank_account_type" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gym_payout_accounts_document" CHECK ("gym_payout_accounts"."holder_document" ~ '^([0-9]{11}|[0-9]{14})$'),
	CONSTRAINT "gym_payout_accounts_bank" CHECK ("gym_payout_accounts"."bank_code" ~ '^[0-9]{3}$')
);
--> statement-breakpoint
ALTER TABLE "gym_payout_accounts" ADD CONSTRAINT "gym_payout_accounts_gym_id_gyms_id_fk" FOREIGN KEY ("gym_id") REFERENCES "public"."gyms"("id") ON DELETE cascade ON UPDATE no action;