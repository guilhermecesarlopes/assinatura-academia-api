ALTER TABLE "gyms" DROP CONSTRAINT "gyms_approved";--> statement-breakpoint
ALTER TABLE "webhook_events" ALTER COLUMN "provider" SET DEFAULT 'appmax';--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "provider_order_id" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "provider_subscription_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "provider_customer_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_order_id_unique" UNIQUE("provider_order_id");--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_provider_subscription_id_unique" UNIQUE("provider_subscription_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_provider_customer_id_unique" UNIQUE("provider_customer_id");--> statement-breakpoint
ALTER TABLE "gyms" ADD CONSTRAINT "gyms_approved" CHECK ("gyms"."status" <> 'approved' OR "gyms"."approved_at" IS NOT NULL);