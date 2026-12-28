CREATE TABLE "testingGroups" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "name" character varying NOT NULL,
  "description" character varying,
  "stage" character varying,
  "flags" character varying[] NOT NULL DEFAULT '{}',
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "testingGroups_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "testingGroups_lower_name_uq" ON "testingGroups" (lower("name"));
--> statement-breakpoint
CREATE TABLE "testingGroupInviteLinks" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "testingGroupId" uuid NOT NULL,
  "label" character varying,
  "token" character varying NOT NULL,
  "maxUses" integer,
  "uses" integer NOT NULL DEFAULT 0,
  "expiresAt" timestamp with time zone,
  "revokedAt" timestamp with time zone,
  "createdBy" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "testingGroupInviteLinks_testingGroupId_fkey" FOREIGN KEY ("testingGroupId") REFERENCES "testingGroups" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "testingGroupInviteLinks_token_uq" UNIQUE ("token"),
  CONSTRAINT "testingGroupInviteLinks_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "testingGroupInviteLinks_testingGroupId_idx" ON "testingGroupInviteLinks" ("testingGroupId");
--> statement-breakpoint
CREATE TABLE "testingGroupMembers" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "testingGroupId" uuid NOT NULL,
  "userId" uuid NOT NULL,
  "inviteLinkId" uuid,
  "addedBy" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "testingGroupMembers_testingGroupId_fkey" FOREIGN KEY ("testingGroupId") REFERENCES "testingGroups" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "testingGroupMembers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "testingGroupMembers_inviteLinkId_fkey" FOREIGN KEY ("inviteLinkId") REFERENCES "testingGroupInviteLinks" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "testingGroupMembers_testingGroupId_userId_uq" UNIQUE ("testingGroupId", "userId"),
  CONSTRAINT "testingGroupMembers_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "testingGroupMembers_userId_idx" ON "testingGroupMembers" ("userId");
--> statement-breakpoint
CREATE INDEX "testingGroupMembers_inviteLinkId_idx" ON "testingGroupMembers" ("inviteLinkId");
--> statement-breakpoint
INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_testingGroups_lower_name_uq', '{"type":"index","name":"testingGroups_lower_name_uq","sql":"CREATE UNIQUE INDEX \"testingGroups_lower_name_uq\" ON \"testingGroups\" (lower(\"name\"));"}'::jsonb);
