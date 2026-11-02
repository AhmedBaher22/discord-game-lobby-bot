# Discord Game Lobby Bot

Lets members of a Discord server start lobbies for any multiplayer game, notifies the people who play it, and creates a size-capped temporary voice channel once the lobby fills.

**Current state: Milestone 1 (foundation).** The bot runs and has server settings, a database and background jobs. Player-facing features start in Milestone 2. See the [Milestone 1 plan](docs/milestones/M1-foundation-plan.md).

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
| `/admin config view` | Manage Server | Show settings |
| `/admin config lobby-channel` | Manage Server | Where lobby posts go |
| `/admin config not-playing-role` | Manage Server | Role that opts members out of notifications |
| `/admin config limits` | Manage Server | Empty-channel timer, escalation timer, caps |
| `/admin config notify-via` | Manage Server | Default notification delivery |
| `/admin config timezone` | Manage Server | Default timezone |
| `/admin category add` / `remove` / `list` | Manage Server | Where temporary channels may be created |
| `/admin check` | Manage Server | Check permissions, services and setup. `probe-vc:true` also creates a real locked channel. |
| `/admin test-job` | Manage Server | Post to this channel from a delayed background job |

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

## How it's organized

```text
src/
  index.ts       Starts the bot, the worker or both (PROCESS_ROLE)
  config/        Environment validation
  db/            Connection, schema, migrations
  domain/        Business rules. Must not import discord.js (enforced by ESLint).
  queue/         Job definitions, worker and handlers
  discord/       Client, interaction router, commands, events
  scripts/       Command-line tools
tests/
  unit/          No services needed
  integration/   Real Postgres and Redis
drizzle/         Generated migrations (committed)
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
