CREATE TABLE "crosssell_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"airtable_record_id" text NOT NULL,
	"organization_id" uuid,
	"name" text NOT NULL,
	"city" text,
	"department" text,
	"groupement" text,
	"siren" text,
	"contact_name" text,
	"email" text,
	"phone" text,
	"metrics" jsonb NOT NULL,
	"score" integer DEFAULT 0 NOT NULL,
	"tier" text DEFAULT 'plus_tard' NOT NULL,
	"explanation" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"angle" text,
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
ALTER TABLE "crosssell_accounts" ADD CONSTRAINT "crosssell_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crosssell_accounts" ADD CONSTRAINT "crosssell_accounts_follow_up_by_users_id_fk" FOREIGN KEY ("follow_up_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "crosssell_airtable_uq" ON "crosssell_accounts" USING btree ("airtable_record_id");--> statement-breakpoint
CREATE INDEX "crosssell_score_idx" ON "crosssell_accounts" USING btree ("score");