# Discord Game Lobby Bot

Lets members of a Discord server start lobbies for any multiplayer game, notifies the people who play it, and creates a size-capped temporary voice channel once the lobby fills.

**Current state: Milestone 2 (game catalog).** On top of Milestone 1's foundation, every multiplayer game is searchable with its party size per mode, per server. Lobbies come in Milestone 4. See the [Milestone 2 plan](docs/milestones/M2-game-catalog-plan.md).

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

## The game catalog

A party size is decided in one place (`src/domain/catalog/party-size.ts`), in this order:

1. A server's own override (`/admin game set-size`), between 2 and 99, never capped.
2. The hand-checked list in `data/catalog/curated.csv`.
3. An estimate from IGDB's co-op maximum, or its whole-match maximum when that fits one party.
4. Otherwise the server's squad cap, shown as an estimate.

Anything except an override is capped at the server's squad cap (`/admin config limits squad-cap`), unless the list marks the mode `cap_exempt`.

**Editing the list:** open `data/catalog/curated.csv` in a spreadsheet. One row per mode; game-level columns (`igdb_slug`, `igdb_id`, `ingame_voice`, `aliases`, `verified`) can stay blank on a game's later rows. Run `npm run catalog:curated -- --check`, then `npm run catalog:curated`. CI validates the file on every push.

**IGDB:** with `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` set, the worker refreshes the catalog every night at 04:00 UTC. Hand-checked sizes and names are never overwritten. After an import, any hand-checked game IGDB couldn't match is listed; add its `igdb_id` or `igdb_slug` to the list. Game cards credit IGDB.com, as IGDB's terms ask.

## How it's organized

```text
src/
  index.ts       Starts the bot, the worker or both (PROCESS_ROLE)
  config/        Environment validation
  db/            Connection, schema, migrations
  domain/        Business rules. Must not import discord.js (enforced by ESLint).
  integrations/  Outside services: the IGDB client and importer
  queue/         Job definitions, worker and handlers
  discord/       Client, interaction router, commands, events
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
