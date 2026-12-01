import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "backupNotificationPreferences" (
  "userId" uuid NOT NULL,
  "onSuccess" boolean NOT NULL,
  "onWarning" boolean NOT NULL,
  "onFailure" boolean NOT NULL,
  "frequency" character varying NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "backupNotificationPreferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "backupNotificationPreferences_pkey" PRIMARY KEY ("userId")
);`.execute(db);
  await sql`CREATE TABLE "connectionBackupNotificationPreferences" (
  "connectionId" uuid NOT NULL,
  "onSuccess" boolean NOT NULL,
  "onWarning" boolean NOT NULL,
  "onFailure" boolean NOT NULL,
  "frequency" character varying NOT NULL,
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "connectionBackupNotificationPreferences_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "connectionBackupNotificationPreferences_pkey" PRIMARY KEY ("connectionId")
);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "backupNotificationPreferences";`.execute(db);
  await sql`DROP TABLE "connectionBackupNotificationPreferences";`.execute(db);
}
