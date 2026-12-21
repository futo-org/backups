import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "billingPaymentAuthorizations" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "billingCheckoutId" uuid NOT NULL,
  "billingSubscriptionId" uuid,
  "userId" uuid,
  "selectedCountry" character varying NOT NULL,
  "billingCountry" character varying,
  "authorizationVersion" character varying NOT NULL,
  "termsVersion" character varying NOT NULL,
  "disclosure" character varying NOT NULL,
  "authorizationText" character varying NOT NULL,
  "acceptedAt" timestamp with time zone NOT NULL,
  "completedAt" timestamp with time zone,
  "providerPaymentMethodId" character varying,
  "providerSetupIntentId" character varying,
  "revokedAt" timestamp with time zone,
  "revocationReason" character varying,
  CONSTRAINT "billingPaymentAuthorizations_billingCheckoutId_fkey" FOREIGN KEY ("billingCheckoutId") REFERENCES "billingCheckouts" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "billingPaymentAuthorizations_billingCheckoutId_uq" UNIQUE ("billingCheckoutId"),
  CONSTRAINT "billingPaymentAuthorizations_billingSubscriptionId_fkey" FOREIGN KEY ("billingSubscriptionId") REFERENCES "billingSubscriptions" ("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "billingPaymentAuthorizations_billingSubscriptionId_uq" UNIQUE ("billingSubscriptionId"),
  CONSTRAINT "billingPaymentAuthorizations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "billingPaymentAuthorizations_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "billingPaymentAuthorizations_userId_idx" ON "billingPaymentAuthorizations" ("userId");`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "billingPaymentAuthorizations";`.execute(db);
}
