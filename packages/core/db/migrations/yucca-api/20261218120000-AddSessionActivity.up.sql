ALTER TABLE "sessions" ADD "createdAt" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "createdAt" SET DEFAULT now();
--> statement-breakpoint
ALTER TABLE "sessions" ADD "lastSeenAt" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "sessions" ADD "lastSeenIp" character varying;
--> statement-breakpoint
ALTER TABLE "sessions" ADD "userAgent" character varying;
