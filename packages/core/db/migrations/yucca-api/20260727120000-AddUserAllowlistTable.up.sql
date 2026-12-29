CREATE TABLE "userAllowlist" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "email" character varying NOT NULL,
  "inviteCode" character varying NOT NULL,
  "invited" boolean NOT NULL DEFAULT false,
  "inviteUsed" boolean NOT NULL DEFAULT false,
  "inviteUsedAt" timestamp with time zone,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "userAllowlist_email_uq" UNIQUE ("email"),
  CONSTRAINT "userAllowlist_inviteCode_uq" UNIQUE ("inviteCode"),
  CONSTRAINT "userAllowlist_pkey" PRIMARY KEY ("id")
);
