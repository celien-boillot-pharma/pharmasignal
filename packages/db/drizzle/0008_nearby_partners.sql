ALTER TABLE "organizations" ADD COLUMN "nearby_partners_count" integer;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "nearby_partner_ids" uuid[];--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "nearest_partner_km" double precision;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "nearest_partner_city" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "department_partners_count" integer;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "nearby_computed_at" timestamp with time zone;