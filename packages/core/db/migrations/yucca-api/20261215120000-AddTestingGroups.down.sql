DROP TABLE "testingGroupMembers";
--> statement-breakpoint
DROP TABLE "testingGroupInviteLinks";
--> statement-breakpoint
DROP TABLE "testingGroups";
--> statement-breakpoint
DELETE FROM "migration_overrides" WHERE "name" = 'index_testingGroups_lower_name_uq';
