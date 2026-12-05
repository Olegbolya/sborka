ALTER TABLE "reports" ADD COLUMN "room_event_id" text;--> statement-breakpoint
ALTER TABLE "room_events" ADD COLUMN "ref_seq" integer;--> statement-breakpoint
ALTER TABLE "room_events" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_room_event_id_room_events_id_fk" FOREIGN KEY ("room_event_id") REFERENCES "public"."room_events"("id") ON DELETE set null ON UPDATE no action;