CREATE TABLE "work_not_published_appeals" (
	"id" serial PRIMARY KEY NOT NULL,
	"work_id" integer NOT NULL,
	"creator_id" integer,
	"statement" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by" integer,
	"resolved_at" timestamp with time zone,
	"resolution_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD COLUMN "rating_row" text;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD COLUMN "rating_cell" text;--> statement-breakpoint
ALTER TABLE "works" ADD COLUMN "not_published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "work_not_published_appeals" ADD CONSTRAINT "work_not_published_appeals_work_id_works_id_fk" FOREIGN KEY ("work_id") REFERENCES "public"."works"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_not_published_appeals" ADD CONSTRAINT "work_not_published_appeals_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_not_published_appeals" ADD CONSTRAINT "work_not_published_appeals_resolved_by_admin_accounts_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."admin_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_not_published_appeals_status" ON "work_not_published_appeals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "idx_not_published_appeals_work" ON "work_not_published_appeals" USING btree ("work_id","status");