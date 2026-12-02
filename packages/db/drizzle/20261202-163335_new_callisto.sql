CREATE TABLE "recurring_obligation_completions" (
	"id" serial PRIMARY KEY NOT NULL,
	"obligation_id" text NOT NULL,
	"period_key" text NOT NULL,
	"outcome" text NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"completed_by" integer,
	"confirmation" text,
	"amount_paid" numeric,
	"notes" text,
	"skip_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sales_tax_filing_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"period" text NOT NULL,
	"effective_from" text NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recurring_obligation_completions" ADD CONSTRAINT "recurring_obligation_completions_completed_by_admin_accounts_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."admin_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_tax_filing_settings" ADD CONSTRAINT "sales_tax_filing_settings_confirmed_by_admin_accounts_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."admin_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_recurring_obligation_completions_period" ON "recurring_obligation_completions" USING btree ("obligation_id","period_key");--> statement-breakpoint
CREATE INDEX "idx_recurring_obligation_completions_completed" ON "recurring_obligation_completions" USING btree ("completed_at");