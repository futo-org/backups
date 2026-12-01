import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "billingAccounts" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "ownerId" uuid NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingAccounts_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "billingAccounts_ownerId_uq" UNIQUE ("ownerId"),
  CONSTRAINT "billingAccounts_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE TABLE "billingAccountInvites" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "billingAccountId" uuid NOT NULL,
  "email" character varying NOT NULL,
  "tokenHash" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "expiresAt" timestamp with time zone NOT NULL,
  "emailSentAt" timestamp with time zone,
  "acceptedAt" timestamp with time zone,
  "acceptedByUserId" uuid,
  "revokedAt" timestamp with time zone,
  CONSTRAINT "billingAccountInvites_billingAccountId_fkey" FOREIGN KEY ("billingAccountId") REFERENCES "billingAccounts" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "billingAccountInvites_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "billingAccountInvites_tokenHash_uq" UNIQUE ("tokenHash"),
  CONSTRAINT "billingAccountInvites_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingAccountInvites_billingAccountId_idx" ON "billingAccountInvites" ("billingAccountId");`.execute(
    db,
  );
  await sql`CREATE TABLE "billingAccountMembers" (
  "userId" uuid NOT NULL,
  "billingAccountId" uuid NOT NULL,
  "joinedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingAccountMembers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "billingAccountMembers_billingAccountId_fkey" FOREIGN KEY ("billingAccountId") REFERENCES "billingAccounts" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "billingAccountMembers_pkey" PRIMARY KEY ("userId")
);`.execute(db);
  await sql`CREATE INDEX "billingAccountMembers_billingAccountId_idx" ON "billingAccountMembers" ("billingAccountId");`.execute(
    db,
  );
  await sql`INSERT INTO "billingAccounts" ("ownerId", "createdAt") SELECT "id", "createdAt" FROM "users";`.execute(db);
  await sql`INSERT INTO "billingAccountMembers" ("userId", "billingAccountId", "joinedAt")
SELECT "ownerId", "id", "createdAt" FROM "billingAccounts";`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "billingAccountInvites";`.execute(db);
  await sql`DROP TABLE "billingAccountMembers";`.execute(db);
  await sql`DROP TABLE "billingAccounts";`.execute(db);
}
