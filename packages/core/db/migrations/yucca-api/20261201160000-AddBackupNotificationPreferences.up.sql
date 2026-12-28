CREATE TABLE "backupNotificationPreferences" (
  "userId" uuid NOT NULL,
  "onSuccess" boolean NOT NULL,
  "onWarning" boolean NOT NULL,
  "onFailure" boolean NOT NULL,
  "frequency" character varying NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "backupNotificationPreferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "backupNotificationPreferences_pkey" PRIMARY KEY ("userId")
);
--> statement-breakpoint
CREATE TABLE "connectionBackupNotificationPreferences" (
  "connectionId" uuid NOT NULL,
  "onSuccess" boolean NOT NULL,
  "onWarning" boolean NOT NULL,
  "onFailure" boolean NOT NULL,
  "frequency" character varying NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "connectionBackupNotificationPreferences_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "connectionBackupNotificationPreferences_pkey" PRIMARY KEY ("connectionId")
);
