CREATE TYPE "public"."delivery" AS ENUM('server_default', 'dm', 'channel');--> statement-breakpoint
CREATE TYPE "public"."notify_scope" AS ENUM('everyone', 'friends', 'nobody');--> statement-breakpoint
CREATE TYPE "public"."relation_kind" AS ENUM('ignore', 'block');--> statement-breakpoint
CREATE TYPE "public"."user_game_source" AS ENUM('manual', 'presence', 'steam');--> statement-breakpoint
CREATE TYPE "public"."while_playing" AS ENUM('never', 'same_game');--> statement-breakpoint
CREATE TABLE "unmatched_activity_name" (
	"search_name" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"seen_count" integer DEFAULT 0 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_game" (
	"user_id" bigint NOT NULL,
	"game_id" integer NOT NULL,
	"source" "user_game_source" DEFAULT 'manual' NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_game_user_id_game_id_pk" PRIMARY KEY("user_id","game_id")
);
--> statement-breakpoint
CREATE TABLE "user_guild_mute" (
	"user_id" bigint NOT NULL,
	"guild_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_guild_mute_user_id_guild_id_pk" PRIMARY KEY("user_id","guild_id")
);
--> statement-breakpoint
CREATE TABLE "user_profile" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"online_scope" "notify_scope" DEFAULT 'everyone' NOT NULL,
	"idle_scope" "notify_scope" DEFAULT 'friends' NOT NULL,
	"while_playing" "while_playing" DEFAULT 'never' NOT NULL,
	"delivery" "delivery" DEFAULT 'server_default' NOT NULL,
	"auto_add_played" boolean DEFAULT false NOT NULL,
	"paused_until" timestamp with time zone,
	"dm_failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_relation" (
	"user_id" bigint NOT NULL,
	"target_id" bigint NOT NULL,
	"kind" "relation_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_relation_user_id_target_id_pk" PRIMARY KEY("user_id","target_id"),
	CONSTRAINT "user_relation_not_self" CHECK ("user_relation"."user_id" <> "user_relation"."target_id")
);
--> statement-breakpoint
ALTER TABLE "user_game" ADD CONSTRAINT "user_game_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_guild_mute" ADD CONSTRAINT "user_guild_mute_guild_id_guild_settings_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guild_settings"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_game_game_user_idx" ON "user_game" USING btree ("game_id","user_id");--> statement-breakpoint
CREATE INDEX "user_guild_mute_guild_idx" ON "user_guild_mute" USING btree ("guild_id");--> statement-breakpoint
CREATE INDEX "user_relation_target_user_idx" ON "user_relation" USING btree ("target_id","user_id");