CREATE TABLE "meetings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"event_uri" text,
	"event_name" text NOT NULL,
	"host_name" text,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone,
	"status" text NOT NULL,
	"no_show" boolean DEFAULT false NOT NULL,
	"rescheduled" boolean DEFAULT false NOT NULL,
	"invitee_name" text,
	"invitee_email" text,
	"invitee_phone" text,
	"pharmacy_name" text,
	"organization_id" uuid,
	"booked_at" timestamp with time zone NOT NULL,
	"canceled_at" timestamp with time zone,
	"canceled_by" text,
	"utm" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "meetings_source_external_uq" ON "meetings" USING btree ("source","external_id");--> statement-breakpoint
CREATE INDEX "meetings_start_idx" ON "meetings" USING btree ("start_time");--> statement-breakpoint
CREATE INDEX "meetings_booked_idx" ON "meetings" USING btree ("booked_at");--> statement-breakpoint
CREATE INDEX "meetings_org_idx" ON "meetings" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "meetings_email_idx" ON "meetings" USING btree (lower("invitee_email"));