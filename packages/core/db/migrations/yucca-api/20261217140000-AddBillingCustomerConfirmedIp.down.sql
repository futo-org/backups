DROP INDEX "billingCustomers_confirmedIpAt_idx";
--> statement-breakpoint
ALTER TABLE "billingCustomers" DROP COLUMN "confirmedIpAt";
--> statement-breakpoint
ALTER TABLE "billingCustomers" DROP COLUMN "confirmedIp";
