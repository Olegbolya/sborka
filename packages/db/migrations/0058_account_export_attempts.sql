CREATE TABLE "account_export_attempts" (
	"job_id" text NOT NULL,
	"generation" integer NOT NULL,
	"directory_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	CONSTRAINT "account_export_attempts_job_id_generation_pk" PRIMARY KEY("job_id","generation"),
	CONSTRAINT "account_export_attempts_directory_id_unique" UNIQUE("directory_id"),
	CONSTRAINT "account_export_attempts_generation_ck" CHECK ("account_export_attempts"."generation" > 0)
);
--> statement-breakpoint
ALTER TABLE "account_export_attempts" ADD CONSTRAINT "account_export_attempts_job_id_account_export_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."account_export_jobs"("id") ON DELETE restrict ON UPDATE no action;