CREATE TABLE "source_push_queue" (
	"id" serial PRIMARY KEY NOT NULL,
	"source_id" integer NOT NULL,
	"normalized_url" text NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"topic_id" integer,
	"handled_at" timestamp with time zone,
	CONSTRAINT "source_push_queue_normalized_url_unique" UNIQUE("normalized_url"),
	CONSTRAINT "source_push_queue_state_check" CHECK ("source_push_queue"."state" in ('pending', 'sent', 'grouped', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "forums" ADD COLUMN "notify_new" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD COLUMN "source_hourly_limit" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "notify_new" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "source_push_queue" ADD CONSTRAINT "source_push_queue_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_push_queue_state_idx" ON "source_push_queue" USING btree ("state","handled_at");--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_source_limit_check" CHECK ("notification_settings"."source_hourly_limit" between 1 and 60);