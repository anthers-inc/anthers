CREATE TABLE "recurring_obligation_reversals" (
	"id" serial PRIMARY KEY NOT NULL,
	"obligation_id" text NOT NULL,
	"period_key" text NOT NULL,
	"reason" text NOT NULL,
	"reversed_by" integer,
	"reversed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"completed_by" integer,
	"confirmation" text,
	"amount_paid" numeric,
	"notes" text,
	"skip_reason" text
);
--> statement-breakpoint
ALTER TABLE "recurring_obligation_reversals" ADD CONSTRAINT "recurring_obligation_reversals_reversed_by_admin_accounts_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "public"."admin_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_recurring_obligation_reversals_period" ON "recurring_obligation_reversals" USING btree ("obligation_id","period_key","reversed_at");