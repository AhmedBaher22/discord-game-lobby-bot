CREATE TYPE "public"."alias_source" AS ENUM('igdb', 'curated');--> statement-breakpoint
CREATE TYPE "public"."catalog_import_kind" AS ENUM('full', 'incremental', 'curated');--> statement-breakpoint
CREATE TYPE "public"."catalog_import_status" AS ENUM('running', 'ok', 'failed');--> statement-breakpoint
CREATE TYPE "public"."size_source" AS ENUM('curated', 'igdb_coop', 'igdb_total', 'estimated', 'custom');--> statement-breakpoint
CREATE TABLE "catalog_import_run" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" "catalog_import_kind" NOT NULL,
	"status" "catalog_import_status" DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"games_upserted" integer DEFAULT 0 NOT NULL,
	"games_linked" integer DEFAULT 0 NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "game" (
	"id" serial PRIMARY KEY NOT NULL,
	"igdb_id" integer,
	"guild_id" bigint,
	"name" text NOT NULL,
	"slug" text,
	"search_name" text NOT NULL,
	"cover_image_id" text,
	"release_year" integer,
	"popularity" real DEFAULT 0 NOT NULL,
	"steam_app_id" integer,
	"igdb_online_max" integer,
	"igdb_coop_max" integer,
	"has_ingame_voice" boolean DEFAULT false NOT NULL,
	"curated" boolean DEFAULT false NOT NULL,
	"igdb_updated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_origin" CHECK ("game"."igdb_id" IS NULL OR "game"."guild_id" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "game_alias" (
	"game_id" integer NOT NULL,
	"alias" text NOT NULL,
	"search_alias" text NOT NULL,
	"source" "alias_source" NOT NULL,
	CONSTRAINT "game_alias_game_id_search_alias_pk" PRIMARY KEY("game_id","search_alias")
);
--> statement-breakpoint
CREATE TABLE "game_mode" (
	"id" serial PRIMARY KEY NOT NULL,
	"game_id" integer NOT NULL,
	"name" text NOT NULL,
	"party_size" integer,
	"size_source" "size_source" NOT NULL,
	"cap_exempt" boolean DEFAULT false NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "game_mode_party_size_range" CHECK ("game_mode"."party_size" IS NULL OR "game_mode"."party_size" BETWEEN 2 AND 99)
);
--> statement-breakpoint
CREATE TABLE "guild_mode_override" (
	"guild_id" bigint NOT NULL,
	"game_mode_id" integer NOT NULL,
	"party_size" integer NOT NULL,
	"updated_by" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guild_mode_override_guild_id_game_mode_id_pk" PRIMARY KEY("guild_id","game_mode_id"),
	CONSTRAINT "guild_mode_override_size_range" CHECK ("guild_mode_override"."party_size" BETWEEN 2 AND 99)
);
--> statement-breakpoint
ALTER TABLE "game" ADD CONSTRAINT "game_guild_id_guild_settings_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guild_settings"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_alias" ADD CONSTRAINT "game_alias_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "game_mode" ADD CONSTRAINT "game_mode_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guild_mode_override" ADD CONSTRAINT "guild_mode_override_guild_id_guild_settings_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guild_settings"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guild_mode_override" ADD CONSTRAINT "guild_mode_override_game_mode_id_game_mode_id_fk" FOREIGN KEY ("game_mode_id") REFERENCES "public"."game_mode"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "game_igdb_id_uq" ON "game" USING btree ("igdb_id");--> statement-breakpoint
CREATE UNIQUE INDEX "game_guild_search_name_uq" ON "game" USING btree ("guild_id","search_name") WHERE "game"."guild_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "game_search_trgm" ON "game" USING gin ("search_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "game_search_prefix" ON "game" USING btree ("search_name" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "game_popularity_idx" ON "game" USING btree ("popularity" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "game_guild_idx" ON "game" USING btree ("guild_id");--> statement-breakpoint
CREATE INDEX "game_slug_idx" ON "game" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "game_alias_search_trgm" ON "game_alias" USING gin ("search_alias" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "game_alias_search_prefix" ON "game_alias" USING btree ("search_alias" text_pattern_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "game_mode_game_name_uq" ON "game_mode" USING btree ("game_id",lower("name"));