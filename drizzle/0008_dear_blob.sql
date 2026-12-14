-- Stop, and delete nothing, if a person has to decide first.
DO $$
DECLARE
	orphans integer;
	clashes integer;
BEGIN
	SELECT count(*) INTO orphans FROM "workspaces" w
		WHERE NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."uuid" = w."account_id");
	IF orphans > 0 THEN
		RAISE EXCEPTION '% workspace(s) have an account_id with no account. Fix or delete them, then run the migration again.', orphans;
	END IF;

	SELECT count(*) INTO clashes FROM (
		SELECT lower("email") FROM "accounts" GROUP BY lower("email") HAVING count(*) > 1
	) AS dup;
	IF clashes > 0 THEN
		RAISE EXCEPTION '% email(s) belong to more than one account when case is ignored. Merge or change them, then run the migration again.', clashes;
	END IF;
END $$;--> statement-breakpoint
UPDATE "accounts" SET "email" = lower("email") WHERE "email" <> lower("email");--> statement-breakpoint
-- Remove rows left behind by deleted workspaces and accounts, so the foreign keys can be added.
DELETE FROM "workspace_memberships" m
	WHERE NOT EXISTS (SELECT 1 FROM "workspaces" w WHERE w."uuid" = m."workspace_id")
		OR NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."uuid" = m."account_id");--> statement-breakpoint
DELETE FROM "profiles" p
	WHERE NOT EXISTS (SELECT 1 FROM "workspaces" w WHERE w."uuid" = p."workspace_id")
		OR NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."uuid" = p."account_id");--> statement-breakpoint
DELETE FROM "workspace_invitations" i
	WHERE NOT EXISTS (SELECT 1 FROM "workspaces" w WHERE w."uuid" = i."workspace_id")
		OR NOT EXISTS (SELECT 1 FROM "accounts" a WHERE a."uuid" = i."created_by");--> statement-breakpoint
ALTER TABLE "accounts" DROP CONSTRAINT "accounts_email_unique";--> statement-breakpoint
ALTER TABLE "profiles" ALTER COLUMN "account_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_workspace_id_workspaces_uuid_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("uuid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_account_id_accounts_uuid_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("uuid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invitations" ADD CONSTRAINT "workspace_invitations_workspace_id_workspaces_uuid_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("uuid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invitations" ADD CONSTRAINT "workspace_invitations_created_by_accounts_uuid_fk" FOREIGN KEY ("created_by") REFERENCES "public"."accounts"("uuid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_workspace_id_workspaces_uuid_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("uuid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_memberships" ADD CONSTRAINT "workspace_memberships_account_id_accounts_uuid_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("uuid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_account_id_accounts_uuid_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("uuid") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_email_lower_unique" ON "accounts" USING btree (lower("email"));