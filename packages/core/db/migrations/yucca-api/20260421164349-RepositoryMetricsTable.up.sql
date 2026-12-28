CREATE TABLE "repositoryMetrics" (
  "id" uuid NOT NULL,
  "sizeBytes" bigint NOT NULL,
  "lastBackup" timestamp with time zone,
  "lastSuccessfulBackup" timestamp with time zone,
  "lastBackupDuration" integer,
  CONSTRAINT "repositoryMetrics_id_fkey" FOREIGN KEY ("id") REFERENCES "repositories" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "repositoryMetrics_pkey" PRIMARY KEY ("id")
);
