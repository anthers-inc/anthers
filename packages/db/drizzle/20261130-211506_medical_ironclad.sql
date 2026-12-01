ALTER TABLE "cart_items" DROP CONSTRAINT "cart_items_exactly_one_kind";--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN "project_id" integer;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "project_id" integer;--> statement-breakpoint
ALTER TABLE "purchases" ADD COLUMN "project_title" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "price" numeric;--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cart_items_user_project" ON "cart_items" USING btree ("user_id","project_id") WHERE "cart_items"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_cart_items_project" ON "cart_items" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_purchases_project" ON "purchases" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_exactly_one_kind" CHECK (num_nonnulls("cart_items"."work_id", "cart_items"."badge_id", "cart_items"."project_id") = 1);