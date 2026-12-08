CREATE TABLE "app_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"level" text NOT NULL,
	"pages" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "role_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "hidden_pages" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "app_roles_label_lower_uq" ON "app_roles" USING btree (lower("label"));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_id_app_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."app_roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- ADR 0019: the three built-in roles, with every page visible, and existing users attached to the one of their level.
INSERT INTO "app_roles" ("label", "description", "level", "pages", "is_system") VALUES
  ('Admin', 'Tout voir et tout faire, y compris les utilisateurs et les secrets.', 'admin', ARRAY['growth','organizations','signals','meetings','map','lists','scenarios','pushes','blacklists','crosssell','groupements','scoring','identity','connectors'], true),
  ('Growth', 'Listes, validation des envois, règles et scoring.', 'growth', ARRAY['growth','organizations','signals','meetings','map','lists','scenarios','pushes','blacklists','crosssell','groupements','scoring','identity','connectors'], true),
  ('Lecture', 'Consultation des tableaux de bord et des fiches.', 'reader', ARRAY['growth','organizations','signals','meetings','map','lists','scenarios','pushes','blacklists','crosssell','groupements','scoring','identity','connectors'], true);
--> statement-breakpoint
UPDATE "users" u SET "role_id" = r."id" FROM "app_roles" r WHERE r."is_system" AND r."level" = u."role";
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'ALTER TABLE public.app_roles ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON public.app_roles FROM anon, authenticated';
  END IF;
END $$;
