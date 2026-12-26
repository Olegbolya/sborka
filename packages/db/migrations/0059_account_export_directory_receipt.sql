ALTER TABLE "account_export_attempts" ADD COLUMN "directory_dev" numeric(20, 0);--> statement-breakpoint
ALTER TABLE "account_export_attempts" ADD COLUMN "directory_ino" numeric(20, 0);--> statement-breakpoint
ALTER TABLE "account_export_attempts" ADD CONSTRAINT "account_export_attempts_directory_ck" CHECK (
    ("account_export_attempts"."directory_dev" IS NULL AND "account_export_attempts"."directory_ino" IS NULL) OR
    ("account_export_attempts"."directory_dev" IS NOT NULL AND "account_export_attempts"."directory_ino" IS NOT NULL
      AND "account_export_attempts"."directory_dev" BETWEEN 0 AND 18446744073709551615
      AND "account_export_attempts"."directory_ino" BETWEEN 0 AND 18446744073709551615));
--> statement-breakpoint
-- Cross-version invariants cannot be expressed by a row CHECK.
CREATE FUNCTION guard_export_directory_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.directory_dev IS NULL AND NEW.directory_ino IS NULL THEN RETURN NEW; END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF (OLD.job_id, OLD.generation, OLD.directory_id) IS NOT DISTINCT FROM
       (NEW.job_id, NEW.generation, NEW.directory_id)
       AND (OLD.directory_dev IS NULL OR
         (OLD.directory_dev, OLD.directory_ino) IS NOT DISTINCT FROM (NEW.directory_dev, NEW.directory_ino))
    THEN RETURN NEW; END IF;
  ELSIF OLD.directory_dev IS NULL THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'immutable account export directory identity' USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER account_export_directory_receipt_guard
BEFORE INSERT OR UPDATE OR DELETE ON account_export_attempts
FOR EACH ROW EXECUTE FUNCTION guard_export_directory_receipt();
