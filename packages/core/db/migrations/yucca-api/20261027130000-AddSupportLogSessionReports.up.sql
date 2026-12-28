CREATE TABLE "supportLogSessionReports" (
  "id" uuid NOT NULL,
  "sessionId" uuid NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "supportLogSessionReports_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "supportLogSessions" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "supportLogSessionReports_pkey" PRIMARY KEY ("id")
);
--> statement-breakpoint
CREATE INDEX "supportLogSessionReports_sessionId_idx" ON "supportLogSessionReports" ("sessionId");
