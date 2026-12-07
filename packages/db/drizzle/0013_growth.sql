CREATE TABLE "growth_meetings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hubspot_contact_id" text NOT NULL,
	"email" text,
	"first_name" text,
	"last_name" text,
	"company_name" text,
	"hubspot_company_id" text,
	"organization_id" uuid,
	"apporteur" text NOT NULL,
	"segment" text,
	"booked_at" timestamp with time zone NOT NULL,
	"canal" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"utm_content" text,
	"utm_term" text,
	"planned_by" text,
	"customer_at" timestamp with time zone,
	"override" jsonb,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "growth_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"shared" boolean DEFAULT false NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"filters" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "growth_meetings" ADD CONSTRAINT "growth_meetings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "growth_views" ADD CONSTRAINT "growth_views_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "growth_meetings_contact_uq" ON "growth_meetings" USING btree ("hubspot_contact_id");--> statement-breakpoint
CREATE INDEX "growth_meetings_booked_idx" ON "growth_meetings" USING btree ("booked_at");--> statement-breakpoint
CREATE INDEX "growth_views_owner_idx" ON "growth_views" USING btree ("owner_id");--> statement-breakpoint
-- ADR 0017: same lock as 0012 for the new tables (no-op on plain Postgres).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'ALTER TABLE public.growth_meetings ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE public.growth_views ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON public.growth_meetings, public.growth_views FROM anon, authenticated';
  END IF;
END $$;
