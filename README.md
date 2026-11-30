# Discord Game Lobby Bot

Lets members of a Discord server start lobbies for any multiplayer game, notifies the people who play it, and creates a size-capped temporary voice channel once the lobby fills.

**Current state: Milestone 4 (lobbies).** Members start a lobby for a game, others join with a button, and when it fills everyone gets a private voice channel capped at the party size, which deletes itself once it's no longer used. Notifications about new lobbies come in Milestone 5. See the [Milestone 4 plan](docs/milestones/M4-lobbies-plan.md).

## Requirements

- Node 24 LTS
- Docker Desktop
- A Discord application and a test server. [The setup guide](docs/setup.md) walks through this.

## Quick start

```bash
npm ci
```

```bash
cp .env.example .env
```

Fill in the Discord values in `.env`, then:

```bash
docker compose up -d postgres redis
```

```bash
npm run db:migrate
```

```bash
npm run catalog:curated
```

```bash
npm run commands:deploy
```

```bash
npm run dev
```

Then, in Discord's message box in your test server (not the terminal), run `/ping`.

## Commands

| Command | Who | Purpose |
|---|---|---|
| `/ping` | Everyone, in servers and DMs | Check the bot, database and Redis |
| `/game search` | Everyone, in servers and DMs | A game's modes and party sizes, with a mode dropdown |
| `/games list` / `add` / `remove` | Everyone, in servers and DMs | Your game list: you only hear about lobbies for these |
| `/notifications` | Everyone, in servers and DMs | Who may notify you, pause, delivery, server mutes |
| `/block add` / `remove` / `list` | Everyone, in servers and DMs | Keep away from someone. They are not told. |
| `/ignore add` / `remove` / `list` | Everyone, in servers and DMs | Stop someone's notices both ways, without blocking |
| Right-click a member, Apps, Block or Ignore in lobbies | Everyone, in servers | The quick way to block or ignore |
| `/privacy export` / `delete` | Everyone, in servers and DMs | Get or delete everything the bot stores about you |
| `/admin panel post` | Manage Server | Post a setup panel members use with one click |
| `/lobby start game [mode] [size] [note]` | Everyone, in servers | Start a lobby; your games come first in the suggestions |
| `/lobby list` / `cancel` | Everyone, in servers | Open lobbies here; cancel the one you host |
| Join, Leave, Start now, Cancel on a lobby post | Everyone (Start now and Cancel: the host; admins may cancel) | Run the lobby |
| `/admin config limits lobby-expiry-minutes` | Manage Server | How long an unfilled lobby stays open (default 30) |
| `/admin config view` | Manage Server | Show settings |
| `/admin config lobby-channel` | Manage Server | Where lobby posts go |
| `/admin config not-playing-role` | Manage Server | Role that opts members out of notifications |
| `/admin config limits` | Manage Server | Empty-channel timer, escalation timer, caps |
| `/admin config notify-via` | Manage Server | Default notification delivery |
| `/admin config timezone` | Manage Server | Default timezone |
| `/admin category add` / `remove` / `list` | Manage Server | Where temporary channels may be created |
| `/admin check` | Manage Server | Check permissions, services and setup. `probe-vc:true` also creates a real locked channel. |
| `/admin test-job` | Manage Server | Post to this channel from a delayed background job |
| `/admin game set-size` / `reset` / `overrides` | Manage Server | Change a mode's party size on this server only |
| `/admin game add` / `add-mode` / `remove` | Manage Server | Games only this server can see, such as a private server |

## npm scripts

| Script | Purpose |
|---|---|
| `dev` | Run with reload on change |
| `build`, `start` | Compile to `dist/` and run it |
| `lint`, `format`, `format:check`, `typecheck` | Code checks |
| `test` | Unit tests, no services needed |
| `test:integration` | Tests against the real Postgres and Redis from Docker Compose |
| `db:generate` | Create a migration after changing `src/db/schema/` |
| `db:migrate` | Apply migrations |
| `commands:deploy` | Register slash commands. `-- --target prod` makes them all global. |
| `invite-url` | Print the link that adds the bot to a server |
| `probe:watch-together` | Test launching Watch Together. See the setup guide. |
| `catalog:curated` | Apply `data/catalog/curated.csv`, the hand-checked party sizes. `-- --check` only validates it. |
| `catalog:import` | Import games from IGDB. Needs IGDB keys. `-- --full` re-reads everything. |
| `catalog:review-export` | List popular games not yet hand-checked, ready to fill in. `-- --top 300 --out review.csv` |
| `presence:unmatched` | Game names Discord reported that match no catalog game, to add as aliases. `-- --top 50` |

## The game catalog

A party size is decided in one place (`src/domain/catalog/party-size.ts`), in this order:

1. A server's own override (`/admin game set-size`), between 2 and 99, never capped.
2. The hand-checked list in `data/catalog/curated.csv`.
3. An estimate from IGDB's co-op maximum, or its whole-match maximum when that fits one party.
4. Otherwise the server's squad cap, shown as an estimate.

Anything except an override is capped at the server's squad cap (`/admin config limits squad-cap`), unless the list marks the mode `cap_exempt`.

**Editing the list:** open `data/catalog/curated.csv` in a spreadsheet. One row per mode; game-level columns (`igdb_slug`, `igdb_id`, `ingame_voice`, `aliases`, `verified`) can stay blank on a game's later rows. Run `npm run catalog:curated -- --check`, then `npm run catalog:curated`. CI validates the file on every push.

**IGDB:** with `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` set, the worker refreshes the catalog every night at 04:00 UTC. Hand-checked sizes and names are never overwritten. After an import, any hand-checked game IGDB couldn't match is listed; add its `igdb_id` or `igdb_slug` to the list. Game cards credit IGDB.com, as IGDB's terms ask.

## Players, notifications and privacy

**Who may be notified** is decided in one place, `checkEligibility` in `src/domain/players/eligibility.ts`, and `eligibleAmong` in `audience.ts` checks thousands of people in four queries. Later milestones call these, never their own rules. In order, the first "no" wins:

1. The host and people already in the lobby are skipped.
2. Any ignore or block between the person and the host, in either direction.
3. The game isn't on their list.
4. They have the server's "not playing" role, or muted the server.
5. They paused notifications.
6. They're offline (or invisible) or on Do Not Disturb.
7. They're playing, streaming or competing in something, unless they chose "lobbies for the game I'm playing" and it's that game.
8. Idle: only what they chose for idle (friends only by default).
9. Online: only what they chose for online (everyone by default).
10. A targeted lobby skips everyone outside its target.

"Friends only" matches nobody until friend lists arrive in Milestone 6.

**Ignore and block** (`src/domain/players/relations.ts`) work both ways and are never revealed. Ignore stops notices and matching; block also stops sharing a lobby, group or party.

**Presence** comes from the bot's live gateway cache and is never stored. The bot loads each server's full member list at startup, one server at a time, because Discord sends only online members of large servers and presence updates carry no roles. `/admin check` shows how far it got. With "add games I play" on, a game someone starts playing is added to their list; game names the catalog doesn't know are counted by name only, with no user IDs (`npm run presence:unmatched`).

**What's stored about a player:** their settings, game list, the ignores and blocks they set, and servers they muted. `/privacy export` returns all of it as a file and `/privacy delete` erases it at once. Blocks other people set against someone stay, because they protect those people.

## Lobbies and temporary channels

A lobby is **open** until its last place is taken (**filled**), the host presses Start now with two or more players (**started**), the host or an admin cancels it, everyone leaves, or it reaches its expiry time. Joining locks the lobby row, so two clicks can't take the same place; a block between the joiner and any member refuses the join with a neutral message, and a person is in at most one open lobby per server.

When a lobby fills or starts, the worker job `lobby.open-channels` creates its channel in the first usable lobby category (in the admin's order, skipping missing ones and those at Discord's limit of 50 channels), named like "Valorant 1", capped at the party size and visible only to the members and the bot. Each member gets the link by DM; members whose DMs are closed are mentioned in the lobby channel. Games marked with in-game voice in the hand-checked list get a text channel instead, with a button to add a voice channel. A channel made just before a crash is adopted, not duplicated.

**Cleanup:** the bot process counts who is in each temporary channel from voice states (only the gateway knows this) and stores it in `temp_channel`. `channel.check` jobs delete a voice channel nobody joined after the server's empty-channel timer, a used one 30 seconds after its last person leaves, and a text channel after the timer passes with no message. Deletions only happen while the bot process's heartbeat in Redis says it is counting. After a restart the counts are rebuilt from Discord, and the minute-by-minute sweep catches anything a lost timer missed. Closed lobbies are removed after 30 days.

Moderators with Move Members or Administrator can still drag people into a locked channel; that is Discord's design.

## How it's organized

```text
src/
  index.ts       Starts the bot, the worker or both (PROCESS_ROLE)
  config/        Environment validation
  db/            Connection, schema, migrations
  domain/        Business rules. Must not import discord.js (enforced by ESLint).
  integrations/  Outside services: the IGDB client and importer
  queue/         Job definitions, worker and handlers
  discord/       Client, interaction router, commands, events, player panels
  scripts/       Command-line tools
tests/
  unit/          No services needed
  integration/   Real Postgres and Redis
drizzle/         Generated migrations (committed)
data/catalog/    The hand-checked party size list
```

Conventions that later milestones should follow:

- **Thin handlers.** Discord handlers call `domain/`, where the logic lives.
- **Postgres holds the truth, and a job is only a wake-up call.** Every job handler reloads state and does nothing if things have moved on.
- **Job IDs use `-`, not `:`.** For example `escalate-<lobbyId>-<wave>`. BullMQ refuses all-digit IDs and most IDs with colons, and its source marks the remaining exception for removal.
- **Custom IDs follow `feature:action:id`.** They only find records and are never trusted as data.
- **Migrations are a separate step**, never part of bot startup.

## Running everything in Docker

```bash
docker compose --profile app up --build
```

This builds the image, runs migrations and starts the bot with `/healthz` on port 8080 inside the container. It needs a filled-in `.env`.

## Production and releases

The live bot runs 24/7 on a cloud server (Ubuntu, Docker Compose): Oracle Cloud Always Free in the client's account, or Google Cloud's e2-micro. The guides are in [docs/hosting](docs/hosting). Releases are continuous:

- Work merges into `main` through pull requests, and CI runs on every push.
- **Merging `main` into the `release` branch deploys it.** The Release workflow runs every check on that exact commit; only if all pass, the server builds it, backs up the database, migrates, restarts and waits for `/healthz`.
- If the new version isn't healthy within 2 minutes, the previous one is put back automatically.
- **Run workflow** on the Release workflow redeploys an earlier release commit, for a manual rollback.

| Path | What it is |
|---|---|
| `deploy/bootstrap.sh` | Turns any fresh Ubuntu 22.04/24.04 server (ARM or x86, any provider) into a bot host |
| `deploy/docker-compose.prod.yml` | The production stack: app, Postgres, Redis, no published ports |
| `deploy/ssh-deploy-command.sh`, `deploy/deploy.sh` | The only thing the CI key may run, and the deploy itself |
| `deploy/backup.sh`, `deploy/restore.sh` | Nightly encrypted backups to Backblaze B2, drills and restores |
| `deploy/healthping.sh`, `deploy/syscheck.sh`, `deploy/systemd/` | Monitoring through Healthchecks.io |
| `deploy/test/server-test.sh` | End-to-end test of all of the above, in a throwaway Ubuntu server container |
| `.github/workflows/release.yml` | Checks, then deploy, on every push to `release` |

Day-to-day operations, rollbacks, restores and moving to another provider are covered in [docs/runbook.md](docs/runbook.md).
