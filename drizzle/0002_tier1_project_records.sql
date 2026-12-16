CREATE TABLE "project_records" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"scope" text NOT NULL,
	"collection" text NOT NULL,
	"data_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_records_scope_check" CHECK ("project_records"."scope" in ('preview', 'public')),
	CONSTRAINT "project_records_collection_check" CHECK ("project_records"."collection" ~ '^[a-z0-9_-]{1,40}$')
);
--> statement-breakpoint
ALTER TABLE "project_records" ADD CONSTRAINT "project_records_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_records_project_scope_collection_created_idx" ON "project_records" USING btree ("project_id","scope","collection","created_at" DESC NULLS FIRST);