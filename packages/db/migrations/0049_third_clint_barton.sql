ALTER TABLE "boards" ADD COLUMN "prize_text" text;--> statement-breakpoint
ALTER TABLE "boards" ADD COLUMN "room_names" boolean DEFAULT false NOT NULL;