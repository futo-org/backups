CREATE TABLE "billingNotices" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "kind" character varying NOT NULL,
  "reference" character varying NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "billingNotices_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "billingNotices_userId_kind_reference_uq" UNIQUE ("userId", "kind", "reference"),
  CONSTRAINT "billingNotices_pkey" PRIMARY KEY ("id")
);
