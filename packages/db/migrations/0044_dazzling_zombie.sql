CREATE TABLE "room_rule_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "room_events" ADD COLUMN "text" text;--> statement-breakpoint
ALTER TABLE "room_members" ADD COLUMN "away_noted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "all_online" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "room_rule_runs" ADD CONSTRAINT "room_rule_runs_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_rule_runs_key_uq" ON "room_rule_runs" USING btree ("room_id","rule_id","key");--> statement-breakpoint
CREATE INDEX "room_rule_runs_room_idx" ON "room_rule_runs" USING btree ("room_id","created_at");