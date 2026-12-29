ALTER TABLE "repositoryMeterHistory" DROP COLUMN "storageClusterCode";
--> statement-breakpoint
ALTER TABLE "repositoryMeter" DROP COLUMN "storageClusterCode";
--> statement-breakpoint
ALTER TABLE "repositories" DROP COLUMN "storageClusterCode";
--> statement-breakpoint
ALTER TABLE "repositories" DROP COLUMN "siteCode";
--> statement-breakpoint
DROP TABLE "settings";
