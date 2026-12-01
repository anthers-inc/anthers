ALTER TABLE "works" ADD COLUMN "sales" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "works"
SET "sales" = jsonb_build_array(
	jsonb_build_object(
		'percent', "sale_percent",
		'startsAt', to_char("sale_starts_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
		'endsAt', to_char("sale_ends_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
	)
)
WHERE "sale_percent" IS NOT NULL
	AND "sale_starts_at" IS NOT NULL
	AND "sale_ends_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "works" DROP COLUMN "sale_percent";--> statement-breakpoint
ALTER TABLE "works" DROP COLUMN "sale_starts_at";--> statement-breakpoint
ALTER TABLE "works" DROP COLUMN "sale_ends_at";