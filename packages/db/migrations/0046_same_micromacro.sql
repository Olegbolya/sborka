CREATE TABLE "room_vote_ballots" (
	"id" text PRIMARY KEY NOT NULL,
	"vote_id" text NOT NULL,
	"voter_id" text NOT NULL,
	"candidate_id" text NOT NULL,
	"via_organizer" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "room_votes" (
	"id" text PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"block_id" text NOT NULL,
	"title" text NOT NULL,
	"anonymous" boolean DEFAULT true NOT NULL,
	"results" text DEFAULT 'afterClose' NOT NULL,
	"allow_self" boolean DEFAULT false NOT NULL,
	"candidates" jsonb NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"outcome" text,
	"winners" jsonb,
	"closes_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "room_vote_ballots" ADD CONSTRAINT "room_vote_ballots_vote_id_room_votes_id_fk" FOREIGN KEY ("vote_id") REFERENCES "public"."room_votes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_votes" ADD CONSTRAINT "room_votes_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_vote_ballots_one_uq" ON "room_vote_ballots" USING btree ("vote_id","voter_id");--> statement-breakpoint
CREATE INDEX "room_votes_room_idx" ON "room_votes" USING btree ("room_id","created_at");