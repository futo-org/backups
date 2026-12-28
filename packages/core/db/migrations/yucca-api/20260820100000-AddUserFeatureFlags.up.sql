ALTER TABLE "users" ADD "createdAt" timestamp with time zone NOT NULL DEFAULT now();
--> statement-breakpoint
UPDATE "users" SET "createdAt" = '2026-01-01T00:00:00Z';
--> statement-breakpoint
CREATE TABLE "userFeatureFlagOverride" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "flag" character varying NOT NULL,
  "value" boolean NOT NULL,
  "setBy" character varying NOT NULL,
  "reason" character varying,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "userFeatureFlagOverride_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "userFeatureFlagOverride_userId_flag_uq" UNIQUE ("userId", "flag"),
  CONSTRAINT "userFeatureFlagOverride_pkey" PRIMARY KEY ("id")
);
