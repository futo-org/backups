CREATE TABLE "users" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "sub" character varying NOT NULL,
  "name" character varying NOT NULL,
  "email" character varying NOT NULL,
  CONSTRAINT "users_sub_uq" UNIQUE ("sub"),
  CONSTRAINT "users_email_uq" UNIQUE ("email"),
  CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "users_sub_idx" ON "users" ("sub");
--> statement-breakpoint
CREATE TABLE "repositories" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "worm" boolean NOT NULL,
  CONSTRAINT "repositories_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT "repositories_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "repositories_userId_idx" ON "repositories" ("userId");
--> statement-breakpoint
CREATE TABLE "sessions" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL,
  "accessToken" character varying NOT NULL,
  CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "sessions_accessToken_uq" UNIQUE ("accessToken"),
  CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "sessions_userId_idx" ON "sessions" ("userId");
--> statement-breakpoint
CREATE INDEX "sessions_accessToken_idx" ON "sessions" ("accessToken");
--> statement-breakpoint
CREATE TABLE "migration_overrides" (
  "name" character varying NOT NULL,
  "value" jsonb NOT NULL,
  CONSTRAINT "migration_overrides_pkey" PRIMARY KEY ("name")
);
