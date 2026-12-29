ALTER TABLE "repositories" DROP COLUMN "connectionId";
--> statement-breakpoint
ALTER TABLE "sessions" DROP COLUMN "kind";
--> statement-breakpoint
ALTER TABLE "sessions" DROP COLUMN "connectionId";
--> statement-breakpoint
DROP TABLE "connections";
