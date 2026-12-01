import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "emailCampaigns" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "stage" character varying NOT NULL,
  "category" character varying,
  "subject" character varying NOT NULL,
  "markdown" text NOT NULL,
  "preview" character varying,
  "audience" jsonb NOT NULL,
  "createdBy" character varying NOT NULL,
  "recipientCount" integer NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "scheduledAt" timestamp with time zone,
  "startedAt" timestamp with time zone,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  "revision" integer NOT NULL DEFAULT 0,
  "completedAt" timestamp with time zone,
  "leaseOwner" character varying,
  "leaseExpiresAt" timestamp with time zone,
  CONSTRAINT "emailCampaigns_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE TABLE "emailCampaignRecipients" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "campaignId" uuid NOT NULL,
  "userId" uuid,
  "email" character varying NOT NULL,
  "name" character varying NOT NULL,
  "inviteCode" character varying,
  "status" character varying NOT NULL DEFAULT 'pending',
  "error" text,
  "batchKey" character varying,
  "providerMessageId" character varying,
  "sentAt" timestamp with time zone,
  CONSTRAINT "emailCampaignRecipients_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "emailCampaigns" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "emailCampaignRecipients_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "emailCampaignRecipients_campaignId_email_uq" UNIQUE ("campaignId", "email"),
  CONSTRAINT "emailCampaignRecipients_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "emailCampaignRecipients_userId_idx" ON "emailCampaignRecipients" ("userId");`.execute(db);
  await sql`CREATE TABLE "emailSuppressions" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "email" character varying NOT NULL,
  "reason" character varying NOT NULL,
  "source" character varying NOT NULL,
  "detail" text,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "emailSuppressions_email_reason_uq" UNIQUE ("email", "reason"),
  CONSTRAINT "emailSuppressions_pkey" PRIMARY KEY ("id")
);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "emailSuppressions";`.execute(db);
  await sql`DROP TABLE "emailCampaignRecipients";`.execute(db);
  await sql`DROP TABLE "emailCampaigns";`.execute(db);
}
