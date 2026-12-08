CREATE TABLE "hubspot_action_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"params" jsonb NOT NULL,
	"dry_run" boolean NOT NULL,
	"created_by" uuid,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hubspot_action_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"organization_id" uuid,
	"hubspot_company_id" text,
	"hubspot_contact_id" text,
	"dedup_key" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"hubspot_object_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hubspot_action_batches" ADD CONSTRAINT "hubspot_action_batches_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hubspot_action_items" ADD CONSTRAINT "hubspot_action_items_batch_id_hubspot_action_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."hubspot_action_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hubspot_action_items" ADD CONSTRAINT "hubspot_action_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hubspot_action_batches_created_idx" ON "hubspot_action_batches" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "hubspot_action_items_batch_idx" ON "hubspot_action_items" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "hubspot_action_items_dedup_idx" ON "hubspot_action_items" USING btree ("dedup_key","status");--> statement-breakpoint
-- ADR 0017: same lock as 0012 for the new tables (no-op on plain Postgres).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'ALTER TABLE public.hubspot_action_batches ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE public.hubspot_action_items ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON public.hubspot_action_batches, public.hubspot_action_items FROM anon, authenticated';
  END IF;
END $$;
