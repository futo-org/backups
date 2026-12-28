CREATE TABLE "repositoryMeter" (
  "repositoryId" uuid NOT NULL,
  "sizeBytes" bigint NOT NULL,
  "objectCount" bigint NOT NULL,
  "timestamp" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "repositoryMeter_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "repositoryMeter_pkey" PRIMARY KEY ("repositoryId")
);
--> statement-breakpoint
CREATE TABLE "repositoryMeterHistory" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "repositoryId" uuid NOT NULL,
  "sizeBytes" bigint NOT NULL,
  "objectCount" bigint NOT NULL,
  "timestamp" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "repositoryMeterHistory_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "repositoryMeterHistory_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "repositoryMeterHistory_repositoryId_idx" ON "repositoryMeterHistory" ("repositoryId");
