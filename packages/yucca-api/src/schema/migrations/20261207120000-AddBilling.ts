import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TYPE "audit_action_enum" ADD VALUE 'family.lift-wait';`.execute(db);
  await sql`ALTER TYPE "audit_action_enum" ADD VALUE 'billing.admin';`.execute(db);
  await sql`CREATE TABLE "billingAccountMemberHistory" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "ownerId" uuid NOT NULL,
  "joinedAt" timestamp with time zone NOT NULL,
  "leftAt" timestamp with time zone,
  "waitLiftedAt" timestamp with time zone,
  CONSTRAINT "billingAccountMemberHistory_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingAccountMemberHistory_userId_idx" ON "billingAccountMemberHistory" ("userId");`.execute(
    db,
  );
  await sql`CREATE INDEX "billingAccountMemberHistory_ownerId_idx" ON "billingAccountMemberHistory" ("ownerId");`.execute(
    db,
  );
  await sql`INSERT INTO "billingAccountMemberHistory" ("userId", "ownerId", "joinedAt")
    SELECT member."userId", account."ownerId", member."joinedAt"
    FROM "billingAccountMembers" AS member
    JOIN "billingAccounts" AS account ON account.id = member."billingAccountId";`.execute(db);
  await sql`CREATE TABLE "billingCustomers" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid,
  "provider" character varying NOT NULL,
  "providerCustomerId" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingCustomers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "billingCustomers_userId_uq" UNIQUE ("userId"),
  CONSTRAINT "billingCustomers_provider_providerCustomerId_uq" UNIQUE ("provider", "providerCustomerId"),
  CONSTRAINT "billingCustomers_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE TABLE "billingCheckouts" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "billingCustomerId" uuid NOT NULL,
  "provider" character varying NOT NULL,
  "providerCheckoutId" character varying NOT NULL,
  "route" character varying NOT NULL,
  "expiresAt" timestamp with time zone NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingCheckouts_billingCustomerId_fkey" FOREIGN KEY ("billingCustomerId") REFERENCES "billingCustomers" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "billingCheckouts_provider_providerCheckoutId_uq" UNIQUE ("provider", "providerCheckoutId"),
  CONSTRAINT "billingCheckouts_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingCheckouts_billingCustomerId_idx" ON "billingCheckouts" ("billingCustomerId");`.execute(
    db,
  );
  await sql`CREATE TABLE "billingSubscriptions" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "billingCustomerId" uuid NOT NULL,
  "provider" character varying NOT NULL,
  "providerSubscriptionId" character varying NOT NULL,
  "providerPriceId" character varying NOT NULL,
  "route" character varying NOT NULL,
  "status" character varying NOT NULL,
  "currency" character varying NOT NULL,
  "startedAt" timestamp with time zone NOT NULL,
  "currentPeriodStart" timestamp with time zone NOT NULL,
  "currentPeriodEnd" timestamp with time zone NOT NULL,
  "cancelAt" timestamp with time zone,
  "endedAt" timestamp with time zone,
  "inactiveReason" character varying,
  "billingCountry" character varying,
  "paymentFailedAt" timestamp with time zone,
  "syncedAt" timestamp with time zone NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingSubscriptions_billingCustomerId_fkey" FOREIGN KEY ("billingCustomerId") REFERENCES "billingCustomers" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "billingSubscriptions_provider_providerSubscriptionId_uq" UNIQUE ("provider", "providerSubscriptionId"),
  CONSTRAINT "billingSubscriptions_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE UNIQUE INDEX "billingSubscriptions_one_open_per_customer" ON "billingSubscriptions" ("billingCustomerId") WHERE ("endedAt" IS NULL);`.execute(
    db,
  );
  await sql`CREATE INDEX "billingSubscriptions_billingCustomerId_idx" ON "billingSubscriptions" ("billingCustomerId");`.execute(
    db,
  );
  await sql`CREATE TABLE "billingProviderEvents" (
  "provider" character varying NOT NULL,
  "providerEventId" character varying NOT NULL,
  "billingSubscriptionId" uuid,
  "type" character varying NOT NULL,
  "occurredAt" timestamp with time zone NOT NULL,
  "receivedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingProviderEvents_billingSubscriptionId_fkey" FOREIGN KEY ("billingSubscriptionId") REFERENCES "billingSubscriptions" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "billingProviderEvents_pkey" PRIMARY KEY ("provider", "providerEventId")
);`.execute(db);
  await sql`CREATE INDEX "billingProviderEvents_billingSubscriptionId_idx" ON "billingProviderEvents" ("billingSubscriptionId");`.execute(
    db,
  );
  await sql`CREATE TABLE "billingStatements" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "billingSubscriptionId" uuid NOT NULL,
  "provider" character varying NOT NULL,
  "providerInvoiceId" character varying NOT NULL,
  "status" character varying NOT NULL,
  "periodStart" timestamp with time zone NOT NULL,
  "periodEnd" timestamp with time zone NOT NULL,
  "megabyteMonths" bigint NOT NULL,
  "subtotal" bigint NOT NULL,
  "tax" bigint NOT NULL,
  "total" bigint NOT NULL,
  "currency" character varying NOT NULL,
  "documentUrl" text,
  "syncedAt" timestamp with time zone NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingStatements_billingSubscriptionId_fkey" FOREIGN KEY ("billingSubscriptionId") REFERENCES "billingSubscriptions" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "billingStatements_provider_providerInvoiceId_uq" UNIQUE ("provider", "providerInvoiceId"),
  CONSTRAINT "billingStatements_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingStatements_billingSubscriptionId_idx" ON "billingStatements" ("billingSubscriptionId");`.execute(
    db,
  );
  await sql`CREATE TABLE "billingStatusChanges" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "billingSubscriptionId" uuid NOT NULL,
  "fromStatus" character varying,
  "toStatus" character varying NOT NULL,
  "reason" character varying NOT NULL,
  "changedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingStatusChanges_billingSubscriptionId_fkey" FOREIGN KEY ("billingSubscriptionId") REFERENCES "billingSubscriptions" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "billingStatusChanges_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingStatusChanges_billingSubscriptionId_idx" ON "billingStatusChanges" ("billingSubscriptionId");`.execute(
    db,
  );
  await sql`CREATE TABLE "billingTaxEvidence" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "billingCustomerId" uuid NOT NULL,
  "source" character varying NOT NULL,
  "billingCountry" character varying NOT NULL,
  "billingPostcode" character varying,
  "ipAddress" character varying,
  "collectedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingTaxEvidence_billingCustomerId_fkey" FOREIGN KEY ("billingCustomerId") REFERENCES "billingCustomers" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "billingTaxEvidence_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingTaxEvidence_billingCustomerId_idx" ON "billingTaxEvidence" ("billingCustomerId");`.execute(
    db,
  );
  await sql`CREATE TABLE "billingUsageRecords" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "billingSubscriptionId" uuid NOT NULL,
  "day" timestamp with time zone NOT NULL,
  "userIds" uuid[] NOT NULL,
  "billableBytes" bigint NOT NULL,
  "megabyteMonths" bigint NOT NULL,
  "unitAmountDecimal" character varying NOT NULL,
  "currency" character varying NOT NULL,
  "reportedAt" timestamp with time zone,
  "reportAttempts" integer NOT NULL DEFAULT 0,
  "lastReportError" text,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingUsageRecords_billingSubscriptionId_fkey" FOREIGN KEY ("billingSubscriptionId") REFERENCES "billingSubscriptions" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "billingUsageRecords_billingSubscriptionId_day_uq" UNIQUE ("billingSubscriptionId", "day"),
  CONSTRAINT "billingUsageRecords_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingUsageRecords_billingSubscriptionId_idx" ON "billingUsageRecords" ("billingSubscriptionId");`.execute(
    db,
  );
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_billingSubscriptions_one_open_per_customer', '{"type":"index","name":"billingSubscriptions_one_open_per_customer","sql":"CREATE UNIQUE INDEX \\"billingSubscriptions_one_open_per_customer\\" ON \\"billingSubscriptions\\" (\\"billingCustomerId\\") WHERE (\\"endedAt\\" IS NULL);"}'::jsonb);`.execute(
    db,
  );
  await sql`ALTER TABLE "repositoryMeterHistory"
    ADD "userId" uuid,
    ADD "connectionId" uuid,
    ADD "connectionType" character varying;`.execute(db);
  await sql`UPDATE "repositoryMeterHistory" AS meter
    SET "userId" = repository."userId", "connectionId" = repository."connectionId", "connectionType" = connection."type"
    FROM "repositories" AS repository
    JOIN "connections" AS connection ON connection.id = repository."connectionId"
    WHERE meter."repositoryId" = repository.id;`.execute(db);
  await sql`ALTER TABLE "repositoryMeterHistory"
    ALTER COLUMN "userId" SET NOT NULL,
    ALTER COLUMN "connectionId" SET NOT NULL,
    ALTER COLUMN "connectionType" SET NOT NULL,
    DROP CONSTRAINT "repositoryMeterHistory_repositoryId_fkey";`.execute(db);
  await sql`CREATE INDEX "repositoryMeterHistory_userId_timestamp_idx" ON "repositoryMeterHistory" ("userId", "timestamp");`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DELETE FROM "auditLog" WHERE "action" IN ('family.lift-wait', 'billing.admin');`.execute(db);
  await sql`ALTER TYPE "audit_action_enum" RENAME TO "audit_action_enum_old";`.execute(db);
  await sql`CREATE TYPE "audit_action_enum" AS ENUM ('repository.delete','repository.disable-worm');`.execute(db);
  await sql`ALTER TABLE "auditLog" ALTER COLUMN "action" TYPE audit_action_enum USING "action"::text::audit_action_enum;`.execute(
    db,
  );
  await sql`DROP TYPE "audit_action_enum_old";`.execute(db);
  await sql`DROP TABLE "billingProviderEvents";`.execute(db);
  await sql`DROP TABLE "billingAccountMemberHistory";`.execute(db);
  await sql`DROP TABLE "billingCheckouts";`.execute(db);
  await sql`DROP TABLE "billingStatements";`.execute(db);
  await sql`DROP TABLE "billingStatusChanges";`.execute(db);
  await sql`DROP TABLE "billingUsageRecords";`.execute(db);
  await sql`DROP TABLE "billingSubscriptions";`.execute(db);
  await sql`DROP TABLE "billingTaxEvidence";`.execute(db);
  await sql`DROP TABLE "billingCustomers";`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_billingSubscriptions_one_open_per_customer';`.execute(
    db,
  );
  await sql`DELETE FROM "repositoryMeterHistory" AS meter
    WHERE NOT EXISTS (SELECT FROM "repositories" AS repository WHERE repository.id = meter."repositoryId");`.execute(
    db,
  );
  await sql`DROP INDEX "repositoryMeterHistory_userId_timestamp_idx";`.execute(db);
  await sql`ALTER TABLE "repositoryMeterHistory"
    ADD CONSTRAINT "repositoryMeterHistory_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
    DROP COLUMN "connectionType",
    DROP COLUMN "connectionId",
    DROP COLUMN "userId";`.execute(db);
}
