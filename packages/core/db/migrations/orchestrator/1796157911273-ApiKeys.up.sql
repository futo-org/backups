CREATE TABLE "futo_backups_api_keys" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "userId" text NOT NULL,
  "keyHash" text NOT NULL,
  "prefix" text NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "lastUsedAt" timestamp with time zone,
  CONSTRAINT "futo_backups_api_keys_keyHash_uq" UNIQUE ("keyHash"),
  CONSTRAINT "futo_backups_api_keys_pkey" PRIMARY KEY ("id")
);
