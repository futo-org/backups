ALTER TABLE "discordLinkRequests" DROP CONSTRAINT "discordLinkRequests_allowlistId_fkey";
--> statement-breakpoint
ALTER TABLE "discordLinkRequests" DROP COLUMN "allowlistId";
--> statement-breakpoint
ALTER TABLE "userAllowlist" DROP CONSTRAINT "userAllowlist_batchId_fkey";
--> statement-breakpoint
ALTER TABLE "userAllowlist" DROP CONSTRAINT "userAllowlist_discordUserId_uq";
--> statement-breakpoint
ALTER TABLE "userAllowlist" DROP COLUMN "batchId";
--> statement-breakpoint
ALTER TABLE "userAllowlist" DROP COLUMN "discordUserId";
--> statement-breakpoint
DELETE FROM "userAllowlist" WHERE "email" IS NULL;
--> statement-breakpoint
ALTER TABLE "userAllowlist" ALTER COLUMN "email" SET NOT NULL;
--> statement-breakpoint
DROP TABLE "discordInviteBatches";
