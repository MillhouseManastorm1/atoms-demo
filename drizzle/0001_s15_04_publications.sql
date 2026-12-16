CREATE TABLE "publications" (
	"project_id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"live_version_id" text NOT NULL,
	"title" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unpublished_at" timestamp with time zone,
	CONSTRAINT "publications_slug_unique" UNIQUE("slug"),
	CONSTRAINT "publications_slug_length_check" CHECK (char_length("slug") = 16)
);
--> statement-breakpoint
-- Statement order, hand-adjusted after generation: drizzle-kit emits the
-- ALTER TABLE "versions" ... UNIQUE last, but the composite foreign key below
-- references exactly that unique key, so it must exist first or PostgreSQL
-- rejects the migration with "there is no unique constraint matching given
-- keys for referenced table \"versions\"". No statement was changed.
ALTER TABLE "versions" ADD CONSTRAINT "versions_project_id_id_key" UNIQUE("project_id","id");--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_project_live_version_fkey" FOREIGN KEY ("project_id","live_version_id") REFERENCES "public"."versions"("project_id","id") ON DELETE restrict ON UPDATE no action;