ALTER TABLE "testingGroups" ADD "discordTesterRole" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "discordLinks" ADD "testerRoleGrantedAt" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "discordLinks" ADD "testerWelcomedAt" timestamp with time zone;
