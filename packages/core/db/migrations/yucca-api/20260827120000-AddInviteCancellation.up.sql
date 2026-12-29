ALTER TABLE "discordInviteBatches" ADD "cancelledAt" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "userAllowlist" ADD "discordUsername" character varying;
