CREATE TABLE "pool_distribution_works" (
	"id" serial PRIMARY KEY NOT NULL,
	"subscriber_id" integer,
	"creator_id" integer,
	"work_id" integer DEFAULT 0 NOT NULL,
	"billing_cycle" text NOT NULL,
	"pool_amount" numeric DEFAULT '0.00' NOT NULL,
	"attention_seconds" integer DEFAULT 0 NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pool_distribution_works" ADD CONSTRAINT "pool_distribution_works_subscriber_id_users_id_fk" FOREIGN KEY ("subscriber_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pool_distribution_works" ADD CONSTRAINT "pool_distribution_works_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_pool_dist_work_sub_creator_work_cycle" ON "pool_distribution_works" USING btree ("subscriber_id","creator_id","work_id","billing_cycle");--> statement-breakpoint
CREATE INDEX "idx_pool_dist_works_creator" ON "pool_distribution_works" USING btree ("creator_id","billing_cycle");