CREATE TYPE "public"."lobby_status" AS ENUM('open', 'filled', 'started', 'expired', 'cancelled', 'failed');--> statement-breakpoint
CREATE TYPE "public"."temp_channel_kind" AS ENUM('voice', 'text');--> statement-breakpoint
CREATE TABLE "lobby" (
	"id" serial PRIMARY KEY NOT NULL,
	"guild_id" bigint NOT NULL,
	"host_id" bigint NOT NULL,
	"game_id" integer NOT NULL,
	"mode_id" integer,
	"size" integer NOT NULL,
	"note" text,
	"status" "lobby_status" DEFAULT 'open' NOT NULL,
	"post_channel_id" bigint NOT NULL,
	"post_message_id" bigint,
	"failure_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "lobby_size_range" CHECK ("lobby"."size" BETWEEN 2 AND 99)
);
--> statement-breakpoint
CREATE TABLE "lobby_member" (
	"lobby_id" integer NOT NULL,
	"user_id" bigint NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lobby_member_lobby_id_user_id_pk" PRIMARY KEY("lobby_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "temp_channel" (
	"channel_id" bigint PRIMARY KEY NOT NULL,
	"guild_id" bigint NOT NULL,
	"lobby_id" integer,
	"kind" "temp_channel_kind" NOT NULL,
	"name" text NOT NULL,
	"occupants" integer DEFAULT 0 NOT NULL,
	"had_member" boolean DEFAULT false NOT NULL,
	"last_activity_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "guild_settings" ADD COLUMN "lobby_expiry_min" integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "lobby" ADD CONSTRAINT "lobby_guild_id_guild_settings_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guild_settings"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby" ADD CONSTRAINT "lobby_game_id_game_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."game"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby" ADD CONSTRAINT "lobby_mode_id_game_mode_id_fk" FOREIGN KEY ("mode_id") REFERENCES "public"."game_mode"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby_member" ADD CONSTRAINT "lobby_member_lobby_id_lobby_id_fk" FOREIGN KEY ("lobby_id") REFERENCES "public"."lobby"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_channel" ADD CONSTRAINT "temp_channel_guild_id_guild_settings_guild_id_fk" FOREIGN KEY ("guild_id") REFERENCES "public"."guild_settings"("guild_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temp_channel" ADD CONSTRAINT "temp_channel_lobby_id_lobby_id_fk" FOREIGN KEY ("lobby_id") REFERENCES "public"."lobby"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lobby_open_host_uq" ON "lobby" USING btree ("guild_id","host_id") WHERE "lobby"."status" = 'open';--> statement-breakpoint
CREATE INDEX "lobby_status_expires_idx" ON "lobby" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "lobby_guild_status_idx" ON "lobby" USING btree ("guild_id","status");--> statement-breakpoint
CREATE INDEX "lobby_member_user_idx" ON "lobby_member" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "temp_channel_guild_idx" ON "temp_channel" USING btree ("guild_id");--> statement-breakpoint
CREATE INDEX "temp_channel_lobby_idx" ON "temp_channel" USING btree ("lobby_id");--> statement-breakpoint
ALTER TABLE "guild_settings" ADD CONSTRAINT "lobby_expiry_min_range" CHECK ("guild_settings"."lobby_expiry_min" BETWEEN 5 AND 240);