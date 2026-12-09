CREATE TABLE "room_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"member_id" text NOT NULL,
	"kind" text NOT NULL,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "room_events" ADD COLUMN "topic" text;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "stage" text;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "stage_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "room_entries" ADD CONSTRAINT "room_entries_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "room_entries_room_idx" ON "room_entries" USING btree ("room_id","created_at");