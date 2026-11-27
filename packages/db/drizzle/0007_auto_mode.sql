ALTER TABLE "push_batches" ADD COLUMN "scenario_id" uuid;--> statement-breakpoint
ALTER TABLE "push_batches" ADD COLUMN "auto_approved" boolean DEFAULT false NOT NULL;