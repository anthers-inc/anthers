ALTER TABLE "user_spaces" ADD COLUMN "policy" jsonb;--> statement-breakpoint
UPDATE "user_spaces"
SET "policy" = CASE
	WHEN "read_policy"->>'$type' = 'com.atproto.simplespace.defs#managingAppPolicy'
		THEN jsonb_build_object(
			'$type', 'com.atproto.managedspace.policy',
			'managingApp', "read_policy"->>'managingApp'
		)
	ELSE jsonb_build_object('$type', 'com.atproto.personalspace.policy')
END
WHERE "policy" IS NULL;--> statement-breakpoint
ALTER TABLE "user_spaces" ALTER COLUMN "policy" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "user_spaces" DROP COLUMN "read_policy";--> statement-breakpoint
ALTER TABLE "user_spaces" DROP COLUMN "write_policy";--> statement-breakpoint
ALTER TABLE "user_spaces" DROP COLUMN "app_access";--> statement-breakpoint
UPDATE "user_spaces"
SET "space_uri" = regexp_replace("space_uri", '^at://([^/]+)/space/', 'at:space/\1/')
WHERE "space_uri" LIKE 'at://%/space/%';--> statement-breakpoint
UPDATE "space_outbox"
SET "space_uri" = regexp_replace("space_uri", '^at://([^/]+)/space/', 'at:space/\1/')
WHERE "space_uri" LIKE 'at://%/space/%';--> statement-breakpoint
UPDATE "space_backups"
SET "space_uri" = regexp_replace("space_uri", '^at://([^/]+)/space/', 'at:space/\1/')
WHERE "space_uri" LIKE 'at://%/space/%';--> statement-breakpoint
UPDATE "works"
SET "draft_uri" = regexp_replace("draft_uri", '^at://([^/]+)/space/', 'at:space/\1/')
WHERE "draft_uri" LIKE 'at://%/space/%';--> statement-breakpoint
UPDATE "works"
SET "gated_space_uri" = regexp_replace("gated_space_uri", '^at://([^/]+)/space/', 'at:space/\1/')
WHERE "gated_space_uri" LIKE 'at://%/space/%';--> statement-breakpoint
UPDATE "works"
SET "manifest_uri" = regexp_replace("manifest_uri", '^at://([^/]+)/space/', 'at:space/\1/')
WHERE "manifest_uri" LIKE 'at://%/space/%';--> statement-breakpoint
UPDATE "purchase_receipts"
SET "space_uri" = regexp_replace("space_uri", '^at://([^/]+)/space/', 'at:space/\1/')
WHERE "space_uri" LIKE 'at://%/space/%';