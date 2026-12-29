CREATE TABLE "announcements" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "title" character varying NOT NULL,
  "body" character varying NOT NULL,
  "severity" character varying NOT NULL,
  "dismissable" boolean NOT NULL,
  "showSignedOut" boolean NOT NULL DEFAULT false,
  "linkLabel" character varying,
  "linkUrl" character varying,
  "expiresAt" timestamp with time zone NOT NULL,
  "apps" character varying[] NOT NULL DEFAULT '{}',
  "connectionTypes" character varying[] NOT NULL DEFAULT '{}',
  "featureFlags" character varying[] NOT NULL DEFAULT '{}',
  "testingGroupIds" uuid[] NOT NULL DEFAULT '{}',
  "createdBy" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "announcements_expiresAt_idx" ON "announcements" ("expiresAt");
