ALTER TABLE "data_subject_requests" ADD COLUMN "confirm_user_id" text;--> statement-breakpoint
ALTER TABLE "data_subject_requests" ADD COLUMN "confirm_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "data_subject_requests" ADD COLUMN "confirmed_at" timestamp with time zone;