ALTER TABLE "payments" ADD COLUMN "pack_category_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "pack_quantity" smallint;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_pack_category_id_categories_id_fk" FOREIGN KEY ("pack_category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_pack" CHECK ("payments"."kind" <> 'checkin_pack' OR ("payments"."pack_category_id" IS NOT NULL AND "payments"."pack_quantity" BETWEEN 1 AND 50));