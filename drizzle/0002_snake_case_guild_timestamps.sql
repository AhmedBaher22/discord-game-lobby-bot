-- Custom SQL migration file, put your code below! --
ALTER TABLE "guild_settings" RENAME COLUMN "joinedAt" TO "joined_at";--> statement-breakpoint
ALTER TABLE "guild_settings" RENAME COLUMN "createdAt" TO "created_at";--> statement-breakpoint
ALTER TABLE "guild_settings" RENAME COLUMN "updatedAt" TO "updated_at";
