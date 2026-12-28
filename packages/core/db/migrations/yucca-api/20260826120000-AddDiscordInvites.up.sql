CREATE TABLE "discordInviteBatches" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "guildId" character varying NOT NULL,
  "channelId" character varying NOT NULL,
  "messageId" character varying,
  "maxClaims" integer NOT NULL,
  "createdByDiscordUserId" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "discordInviteBatches_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
ALTER TABLE "userAllowlist" ALTER COLUMN "email" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "userAllowlist" ADD "discordUserId" character varying;
--> statement-breakpoint
ALTER TABLE "userAllowlist" ADD "batchId" uuid;
--> statement-breakpoint
ALTER TABLE "userAllowlist" ADD CONSTRAINT "userAllowlist_discordUserId_uq" UNIQUE ("discordUserId");
--> statement-breakpoint
ALTER TABLE "userAllowlist" ADD CONSTRAINT "userAllowlist_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "discordInviteBatches" ("id") ON UPDATE CASCADE ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "discordLinkRequests" ADD "allowlistId" uuid;
--> statement-breakpoint
ALTER TABLE "discordLinkRequests" ADD CONSTRAINT "discordLinkRequests_allowlistId_fkey" FOREIGN KEY ("allowlistId") REFERENCES "userAllowlist" ("id") ON UPDATE CASCADE ON DELETE CASCADE;
