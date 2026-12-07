CREATE TABLE "room_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"service_member_id" text NOT NULL,
	"holder_member_id" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_by" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text
);
--> statement-breakpoint
ALTER TABLE "room_events" ADD COLUMN "via_member_id" text;--> statement-breakpoint
ALTER TABLE "room_members" ADD COLUMN "blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "room_keys" ADD CONSTRAINT "room_keys_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_keys_live_uq" ON "room_keys" USING btree ("room_id","service_member_id","holder_member_id") WHERE "room_keys"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "room_keys_holder_idx" ON "room_keys" USING btree ("holder_member_id");