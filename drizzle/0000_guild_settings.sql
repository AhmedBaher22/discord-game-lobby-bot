CREATE TYPE "public"."category_kind" AS ENUM('lobby', 'gamenight', 'hangout', 'watch');--> statement-breakpoint
CREATE TYPE "public"."notify_via" AS ENUM('dm', 'channel');--> statement-breakpoint
CREATE TABLE "guild_category" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guild_id" bigint NOT NULL,
	"kind" "category_kind" NOT NULL,
	"label" text NOT NULL,
	"category_id" bigint NOT NULL,
	"position" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "guild_settings" (
	"guild_id" bigint PRIMARY KEY NOT NULL,
	"lobby_channel_id" bigint,
	"not_playing_role_id" bigint,
	"empty_vc_ttl_min" integer DEFAULT 10 NOT NULL,
	"escalation_min" integer DEFAULT 6 NOT NULL,
	"hangout_cap" integer DEFAULT 7 NOT NULL,
	"max_squad_cap" integer DEFAULT 7 NOT NULL,
	"notify_via" "notify_via" DEFAULT 'dm' NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"joinedAt" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "empty_vc_ttl_min_range" CHECK ("guild_settings"."empty_vc_ttl_min" BETWEEN 1 AND 60),
	CONSTRAINT "escalation_min_range" CHECK ("guild_settings"."escalation_min" BETWEEN 1 AND 60),
	CONSTRAINT "hangout_cap_range" CHECK ("guild_settings"."hangout_cap" BETWEEN 2 AND 99),
	CONSTRAINT "max_squad_cap_range" CHECK ("guild_settings"."max_squad_cap" BETWEEN 2 AND 99)
);
--> statement-breakpoint
ALTER TABLE "guild_category" ADD CONSTRAINT "guild_category_guild_id_guild_settings_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guild_settings"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guild_category_guild_category_kind_uq" ON "guild_category" USING btree ("guild_id","category_id","kind");--> statement-breakpoint
CREATE INDEX "guild_category_guild_kind_idx" ON "guild_category" USING btree ("guild_id","kind","position");