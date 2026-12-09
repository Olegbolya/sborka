CREATE TABLE "room_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"room_id" text NOT NULL,
	"key" text NOT NULL,
	"member_id" text NOT NULL,
	"text" text NOT NULL,
	"due_at" timestamp with time zone,
	"points" double precision,
	"variable_id" text,
	"self_complete" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"done_at" timestamp with time zone,
	"done_by" text,
	"done_by_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "room_tasks" ADD CONSTRAINT "room_tasks_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_tasks" ADD CONSTRAINT "room_tasks_member_id_room_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."room_members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "room_tasks_one_uq" ON "room_tasks" USING btree ("room_id","key","member_id");--> statement-breakpoint
CREATE INDEX "room_tasks_member_idx" ON "room_tasks" USING btree ("room_id","member_id");