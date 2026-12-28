CREATE TABLE "winter_houses" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"model" integer NOT NULL,
	"layout" jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"visible" boolean DEFAULT true NOT NULL,
	"guests" boolean DEFAULT false NOT NULL,
	"code" text NOT NULL,
	"decor" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "winter_houses" ADD CONSTRAINT "winter_houses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "winter_houses_code_idx" ON "winter_houses" USING btree ("code");