CREATE TABLE "groupement_health" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"airtable_record_id" text NOT NULL,
	"name" text NOT NULL,
	"comment" text,
	"metrics" jsonb NOT NULL,
	"pharmacies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"score" integer DEFAULT 50 NOT NULL,
	"tier" text DEFAULT 'petit' NOT NULL,
	"alerts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"explanation" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"action" text,
	"potential" integer,
	"follow_up" text,
	"follow_up_note" text,
	"follow_up_by" uuid,
	"follow_up_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "groupement_health" ADD CONSTRAINT "groupement_health_follow_up_by_users_id_fk" FOREIGN KEY ("follow_up_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "groupement_health_airtable_uq" ON "groupement_health" USING btree ("airtable_record_id");--> statement-breakpoint
CREATE INDEX "groupement_health_score_idx" ON "groupement_health" USING btree ("score");