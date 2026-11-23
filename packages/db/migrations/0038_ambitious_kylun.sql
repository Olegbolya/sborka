CREATE TABLE "alert_recipients" (
	"user_id" text PRIMARY KEY NOT NULL,
	"peer_id" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vk_link_codes" ADD COLUMN "purpose" text DEFAULT 'passages' NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_recipients" ADD CONSTRAINT "alert_recipients_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;