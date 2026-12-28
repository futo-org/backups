ALTER TABLE "billingCustomers" ADD "confirmedIp" character varying;
--> statement-breakpoint
ALTER TABLE "billingCustomers" ADD "confirmedIpAt" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX "billingCustomers_confirmedIpAt_idx" ON "billingCustomers" ("confirmedIpAt");
