ALTER TABLE "works" ADD COLUMN "sale_percent" integer;--> statement-breakpoint
ALTER TABLE "works" ADD COLUMN "sale_starts_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "works" ADD COLUMN "sale_ends_at" timestamp with time zone;