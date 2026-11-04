DROP INDEX "game_popularity_idx";--> statement-breakpoint
CREATE INDEX "game_rank_idx" ON "game" USING btree ("curated" DESC NULLS LAST,"popularity" DESC NULLS LAST);