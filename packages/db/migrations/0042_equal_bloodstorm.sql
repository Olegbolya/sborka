CREATE TABLE "room_events" (
	"id" text PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_member_id" text,
	"rule_id" text,
	"variable_id" text,
	"member_id" text,
	"before" jsonb,
	"after" jsonb,
	"note" text,
	"note_hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "state" jsonb DEFAULT '{"shared":{},"members":{}}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "room_events" ADD CONSTRAINT "room_events_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_events_seq_uq" ON "room_events" USING btree ("room_id","seq");--> statement-breakpoint
CREATE INDEX "room_events_actor_idx" ON "room_events" USING btree ("actor_member_id","created_at");