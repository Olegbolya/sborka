CREATE TABLE "account_export_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"expected_ready_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prepare_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	CONSTRAINT "account_export_jobs_owner_ck" CHECK ("account_export_jobs"."owner_id" IS NOT NULL OR "account_export_jobs"."status" = 'REVOKED'),
	CONSTRAINT "account_export_jobs_attempts_ck" CHECK ("account_export_jobs"."attempts" >= 0 AND ("account_export_jobs"."status" NOT IN ('RUNNING', 'READY') OR "account_export_jobs"."attempts" > 0)),
	CONSTRAINT "account_export_jobs_state_ck" CHECK (
      CASE
        WHEN "account_export_jobs"."status" IN ('QUEUED', 'RUNNING') THEN
          "account_export_jobs"."prepare_until" IS NOT NULL AND "account_export_jobs"."prepare_until" > "account_export_jobs"."created_at"
          AND ("account_export_jobs"."expected_ready_id" IS NULL OR "account_export_jobs"."expected_ready_id" <> "account_export_jobs"."id")
          AND CASE WHEN "account_export_jobs"."status" = 'RUNNING' THEN
            "account_export_jobs"."lease_until" IS NOT NULL AND "account_export_jobs"."lease_until" > "account_export_jobs"."created_at" AND "account_export_jobs"."lease_until" <= "account_export_jobs"."prepare_until"
          ELSE "account_export_jobs"."lease_until" IS NULL END
        WHEN "account_export_jobs"."status" IN ('READY', 'FAILED', 'REVOKED') THEN
          "account_export_jobs"."prepare_until" IS NULL AND "account_export_jobs"."lease_until" IS NULL AND "account_export_jobs"."expected_ready_id" IS NULL
        ELSE false
      END)
);
--> statement-breakpoint
ALTER TABLE "account_export_jobs" ADD CONSTRAINT "account_export_jobs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_export_jobs_active_uq" ON "account_export_jobs" USING btree ("owner_id") WHERE "account_export_jobs"."status" IN ('QUEUED', 'RUNNING');--> statement-breakpoint
CREATE UNIQUE INDEX "account_export_jobs_ready_uq" ON "account_export_jobs" USING btree ("owner_id") WHERE "account_export_jobs"."status" = 'READY';--> statement-breakpoint
CREATE INDEX "account_export_jobs_queue_idx" ON "account_export_jobs" USING btree ("status","created_at");--> statement-breakpoint
-- Custom PostgreSQL guard beyond Drizzle's schema model. FK SET NULL keeps cleanup keys only.
CREATE FUNCTION account_export_jobs_guard_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    IF NEW.owner_id IS NOT NULL THEN
      RAISE EXCEPTION 'account export ownership is immutable' USING ERRCODE = '23514';
    END IF;
    NEW.status := 'REVOKED';
    NEW.expected_ready_id := NULL;
    NEW.prepare_until := NULL;
    NEW.lease_until := NULL;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER account_export_jobs_guard_owner
BEFORE UPDATE OF owner_id ON account_export_jobs
FOR EACH ROW EXECUTE FUNCTION account_export_jobs_guard_owner();
