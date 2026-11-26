CREATE TABLE "system_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "org_siret_uq";--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "kind" text DEFAULT 'builtin' NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "config" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "discovered" jsonb;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "last_test_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "last_test_ok" boolean;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "last_test_message" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "is_demo" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "suppression_entries" ADD COLUMN "external_ref" text;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD COLUMN "trigger" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD COLUMN "details" jsonb;--> statement-breakpoint
CREATE INDEX "org_siret_idx" ON "organizations" USING btree ("siret");--> statement-breakpoint
CREATE INDEX "org_hubspot_idx" ON "organizations" USING btree ("hubspot_company_id");--> statement-breakpoint
CREATE INDEX "supp_source_list_idx" ON "suppression_entries" USING btree ("source","list_key") WHERE "suppression_entries"."removed_at" is null;