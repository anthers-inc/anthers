CREATE TABLE "bulk_email_sends" (
	"id" serial PRIMARY KEY NOT NULL,
	"review_key" text NOT NULL,
	"audience_id" text NOT NULL,
	"audience_label" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"html" text NOT NULL,
	"recipients" jsonb NOT NULL,
	"recipient_count" integer NOT NULL,
	"composer_admin_id" integer,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"sent_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "bulk_email_sends_review_key_unique" UNIQUE("review_key")
);
--> statement-breakpoint
ALTER TABLE "bulk_email_sends" ADD CONSTRAINT "bulk_email_sends_composer_admin_id_admin_accounts_id_fk" FOREIGN KEY ("composer_admin_id") REFERENCES "public"."admin_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_bulk_email_sends_queued" ON "bulk_email_sends" USING btree ("queued_at");