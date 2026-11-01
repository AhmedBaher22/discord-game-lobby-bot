# Milestone 1: Foundation & Infrastructure (Implementation Plan)

| | |
|---|---|
| **Status** | Implemented on `milestone/m1-foundation`. Live Discord checks and the first CI run are still pending. |
| **Budget** | 20 hours (Week 1) |
| **Result** | A running bot with a database, a job queue, per-server settings, Docker and CI, and no player-facing features yet |
| **Next milestone** | M2: Game Catalog Hub |

## 1. What this milestone delivers

At the end of M1, the bot runs in a test server and every later feature has what it needs:

- **Bot:** connects to Discord, answers `/ping` in a server and in DMs.
- **Database:** PostgreSQL with versioned migrations.
- **Timers:** Redis and BullMQ, with delayed jobs that survive a restart. This is what the 6-minute escalation and the empty-channel timer will use.
- **Server settings:** admins can set and read per-server settings through slash commands.
- **Tooling:** Docker Compose, CI, structured logs, a README.
- **Early answers to risky questions:** a live test of the locked voice channel and of launching Watch Together.

**Not in M1:** games, lobbies, notifications, friends and matching (M2 onwards), per-user rate limiting (M3), and Sentry, Prometheus and production deployment (M13).

## 2. Changes from the original plan

The original plan is a good outline, but investigation showed these need to change.

| # | Original plan | This plan | Why |
|---|---|---|---|
| 1 | Node 20 | **Node 24 LTS** | Node 20 is end-of-life. The current `vitest` and `eslint` releases also need at least Node 22.12 and 22.13. |
| 2 | TypeScript (latest) | **TypeScript 6.0.x, not 7** | `typescript-eslint` only supports TypeScript below 6.1. |
| 3 | Prisma or Drizzle | **Drizzle** | Later milestones need fuzzy search (`pg_trgm`) and row locks (`FOR UPDATE`). `prisma`'s latest npm release is currently a release candidate. |
| 4 | Full schema v1 in M1 (5 h) | **Only the tables M1 uses (3 h)**, see section 6 | Tables with no code using them can't be tested and would be reworked anyway. The saved time pays for Part G. |
| 5 | Apply for privileged intents in week 1 | **Switch them on in the Developer Portal** | Unverified bots can use them freely. Review only starts to matter at around 75–100 servers, so this is no longer a week-1 risk. |
| 6 | Permissions include Move Members and Use Application Commands | **Remove both, add Manage Events and View Channels** | Nothing in the brief moves users. Slash commands come from the OAuth scope, not a bot permission. Scheduled events (M11) need Manage Events, which the plan left out. |
| 7 | Guild-scoped commands on staging | **DM-capable commands are always global** | Discord doesn't offer guild commands in DMs, so `/games` could never be tested on staging otherwise. |
| 8 | One category per channel type | **Many categories per type** | The client wants several sections (hobbies and so on). Discord's channel limits also require overflow categories later. |
| 9 | No live test of the risky parts | **New Part G** | The earlier feasibility review recommended testing these in week 1. |

## 3. Verified stack

Installed together on Node 24.22 in a throwaway project and tested on 2026-11-01.

| Purpose | Package | Version |
|---|---|---|
| Discord | `discord.js` | 14.28.0 |
| Queue | `bullmq` + `ioredis` | 6.5.3 + 6.0.0 |
| Database | `drizzle-orm` + `pg` | 0.45.4 + 8.23.1 |
| Migrations | `drizzle-kit` | 0.31.11 |
| Validation | `zod` | 4.6.7 |
| Logging | `pino` + `pino-pretty` (dev) | 10.4.0 + 13.2.0 |
| Language | `typescript` + `@types/node` | 6.0.3 + 24.x |
| Dev runner | `tsx` | 4.23.15 |
| Tests | `vitest` | 5.0.5 |
| Lint and format | `eslint` + `typescript-eslint` + `prettier` | 10.14.0 + 8.72.1 + 3.9.10 |
| Containers | `node:24-alpine`, `postgres:18-alpine`, `redis:8-alpine` | Tags confirmed to exist for Postgres and Redis |
| CI | `actions/checkout@v7`, `actions/setup-node@v7` | Current majors |

### What was tested and what wasn't

This table records the state at planning time. Since then, BullMQ, the `pg` driver and the Postgres 18 volume path have all been confirmed against real services. Docker Desktop also had to be upgraded from 4.21 to 4.97, because the old engine froze on image pulls.

| Check | Result |
|---|---|
| Type-check across all the libraries above, in strict mode | Passed |
| ESLint and vitest run | Passed |
| `drizzle-kit generate` produces correct SQL | Passed |
| Migration applied to a real Postgres engine (PGlite), check constraints enforced | Passed |
| Discord ID stored and read back unchanged | **Failed first, then passed.** It returned a JS `BigInt` on PGlite, so the column type now converts explicitly. Part C has a test for it. |
| Bot permission integers | Calculated from `discord.js` flags |
| BullMQ against a real Redis | **Not tested.** Docker isn't running. First thing to confirm in Part D. |
| `pg` driver against a real Postgres server | **Not tested.** Same reason. Confirmed in Part C. |
| Postgres 18 data volume path | **Not tested.** Part A confirms it on first start. |
| Anything against live Discord | **Not tested.** Needs the test bot. Covered by Parts B and G. |
| Whether Manage Roles is needed to set channel overwrites | **Discord's docs don't say.** Part G settles it live. |
| Whether Watch Together can be launched by a bot | **Unconfirmed.** Part G settles it live. |

## 4. What I need from you

Please have these ready before giving the start command.

| # | Item | Details |
|---|---|---|
| 1 | Install Node 24 LTS | You have 22.11, which is too old for the tools above. |
| 2 | Start Docker Desktop | It's installed but not running. |
| 3 | Create a Discord application | At discord.com/developers. Use a **test** app, separate from production. |
| 4 | Turn on two intents | Bot tab: **Server Members** and **Presence**. Leave Message Content off. |
| 5 | Create a test server | Plus a **second Discord account**, to prove that locked channels really block other people. |
| 6 | Create `.env` yourself | I'll provide `.env.example`. Please don't paste the token into chat. |
| 7 | Decide the GitHub repo | See section 10. CI can't run without it. |

## 5. Project structure

```text
src/
  index.ts                 Starts the bot, the worker or both (PROCESS_ROLE)
  config/env.ts            Validates environment variables with zod; fails on startup if wrong
  logger.ts                pino, with the token redacted
  health.ts                GET /healthz for Docker
  db/
    client.ts              Connection pool
    columns.ts             snowflake column type
    schema/                Drizzle tables
    migrate.ts             Runs migrations without needing drizzle-kit in production
  queue/
    connection.ts          Separate Redis connections for producers and workers
    jobs.ts                Job names and zod payloads
    queues.ts              Queue definitions and default job options
    worker.ts              Dispatches jobs to handlers
    handlers/              One file per job
  domain/
    guild-settings/        Settings rules and storage (no discord.js imports)
  discord/
    client.ts              Client, intents and cache limits
    rest.ts                REST-only client for the worker
    router.ts              Sends interactions to handlers; catches errors
    permissions.ts         The required permission list, used by /admin check and the invite link
    commands/              ping, admin
    events/                ready, guildCreate, guildDelete
  scripts/                 deploy-commands, invite-url, probe-watch-together
tests/
  unit/
  integration/
drizzle/                   Generated migrations (committed)
docs/                      Plans, setup guide
```

**Rules that keep later milestones testable:**

1. Discord handlers stay thin, and logic lives in `domain/`. An ESLint rule blocks `discord.js` imports inside `domain/`, so this can't drift.
2. The bot and worker are one codebase and one image. `PROCESS_ROLE=all` runs both for now, and `bot` or `worker` splits them later without code changes.
3. Only the bot holds a gateway connection. The worker talks to Discord over REST.

## 6. Work breakdown

### Part A: Repository & TypeScript (4 h)

1. `package.json`: ES modules, `engines` set to Node 24, exact versions via the lockfile, `.nvmrc`.
2. `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `NodeNext`. This exact configuration passed in the test project.
3. ESLint flat config (including the `domain/` import rule) and Prettier.
4. `env.ts`: validate variables at startup and name the missing one. Load `.env` with Node's built-in `process.loadEnvFile`, so no `dotenv` dependency.
5. npm scripts: `dev`, `build`, `start`, `lint`, `format`, `typecheck`, `test`, `test:integration`, `db:generate`, `db:migrate`, `commands:deploy`, `invite-url`.
6. `.env.example` and the README first draft.

| Variable | Required | Notes |
|---|---|---|
| `DISCORD_TOKEN` | Yes | Secret |
| `DISCORD_APP_ID` | Yes | |
| `DEV_GUILD_ID` | Dev only | Target for instant command updates |
| `DATABASE_URL` | Yes | |
| `REDIS_URL` | Yes | |
| `PROCESS_ROLE` | No | `all` (default), `bot` or `worker` |
| `HEALTH_PORT` | No | Default 8080 |
| `LOG_LEVEL` | No | Default `info` |
| `NODE_ENV` | No | Default `development` |

IGDB and Steam variables arrive with M2 and M12.

**Done when:** `npm run lint`, `typecheck` and `build` all pass on a fresh clone, and a missing `DISCORD_TOKEN` stops startup with a clear message.

### Part B: Discord application, intents & commands (3 h)

**Gateway intents:** `Guilds`, `GuildMembers`, `GuildPresences`, `GuildVoiceStates`, `GuildMessages`. Message Content stays off. `GuildMessages` without it tells us a message happened but not what it said, which is all M4 needs to keep text-only groups' channels alive.

If the portal toggles are off, Discord rejects the connection (close code 4014). The bot will log exactly which setting to enable rather than a generic error.

**Cache limits:** cache no messages. M1 does not download the full member list, and that decision is made in M3 and M5 based on real memory use with 16,500 members.

**Bot permissions:**

| Permission | Needed for | First used |
|---|---|---|
| View Channels, Send Messages, Embed Links, Read Message History | Lobby posts | M1 |
| Manage Channels | Temporary voice channels | M1 (probe) |
| Manage Roles | Setting channel overwrites (being confirmed in Part G) | M1 (probe) |
| Connect | Channel overwrites | M1 (probe) |
| Create Instant Invite | Watch Together | M1 (probe) |
| Create Private Threads, Manage Threads, Send Messages in Threads | Group threads | M6 |
| Manage Events | Scheduled sessions | M11 |

Invite the bot with the full set (permissions integer `369636756497`, scopes `bot` and `applications.commands`) so nobody has to re-invite it later. `npm run invite-url` prints the link. If a server enforces 2FA for moderation, the application owner's account needs 2FA for several of these permissions.

**Registering commands:** a `commands:deploy` script does a bulk overwrite. It doesn't run at startup, because registration has daily limits.

| Command type | Dev | Production |
|---|---|---|
| Works in DMs (`/ping`, later `/games`) | Global on the test app | Global |
| Server only (`/admin`) | `DEV_GUILD_ID`, updates instantly | Global |

A command is never registered both ways, which would show duplicates in Discord.

**Interaction router:**

- One place handles commands, autocomplete, buttons, select menus and modals.
- Custom IDs follow `feature:action:id`. They are only used to look records up and are never trusted as data.
- Discord requires a response within 3 seconds, so handlers declare whether they defer, and the router does it.
- Any unhandled error is logged with an error code, and the user gets a private "something went wrong (code X)" message. The bot keeps running.

**`/ping`:** global, works in servers and DMs. Reports gateway latency, plus database and Redis status.

**Done when:** `/ping` answers in the test server and in a DM with the bot.

### Part C: PostgreSQL schema & migrations (3 h)

**Discord IDs:** stored as `bigint`, exposed in TypeScript as strings through a shared `snowflake` column type, converted explicitly on read. JavaScript numbers can't hold them safely.

**Tables in M1:**

```text
guild_settings
  guild_id            snowflake  PK
  lobby_channel_id    snowflake  NULL
  not_playing_role_id snowflake  NULL
  empty_vc_ttl_min    int        default 10    check 1..60
  escalation_min      int        default 6     check 1..60
  hangout_cap         int        default 7     check 2..99
  max_squad_cap       int        default 7     check 2..99
  notify_via          enum       default 'dm'  (dm, channel)
  timezone            text       default 'UTC'
  joined_at, left_at, created_at, updated_at

guild_category
  id                  uuid       PK
  guild_id            snowflake  FK → guild_settings, cascade
  kind                enum       (lobby, gamenight, hangout, watch)
  label               text       e.g. "Hobbies"
  category_id         snowflake
  position            int        default 0     fill order
  UNIQUE (guild_id, category_id, kind)
```

A server's row is kept when the bot leaves (`left_at` is set), so settings return if it's re-added.

**Tables added by later milestones:**

| Milestone | Tables |
|---|---|
| M2 | `game`, `game_mode`, `game_alias`, plus the `pg_trgm` extension |
| M3 | `user_profile` (with timezone, notify channel, manual "in game" flag), `user_game`, `user_block`, `guild_member`, per-server mute |
| M4 | `lobby`, `lobby_member`, `temp_channel` |
| M5 | `lobby_notification` (one notification per person per lobby) |
| M6–M7 | `friendship`, `group`, `group_member` |
| M8–M9 | `game_night`, `game_night_vote`, `game_night_assignment` |
| M10 | `party`, `party_member` |
| M11 | `scope`, per-scope setting overrides, `schedule_group`, `schedule_slot`, `schedule_response` |

**Migrations:**

- `drizzle-kit generate` creates the SQL, which is committed and reviewed.
- `src/db/migrate.ts` applies it, so the production image doesn't need dev tools.
- Migrations run as a separate step before the app starts, never inside the bot's startup.

**Done when:** migrations apply to an empty Postgres 18 container, re-running them changes nothing, a 19-digit Discord ID comes back unchanged through the real `pg` driver, and out-of-range values are rejected by the database.

### Part D: Redis, job queue & scheduler (4 h)

**The rule for all timed work:** Postgres holds the truth, and a job is only a wake-up call. Every handler reloads the current state and does nothing if things have moved on. For example, the escalation job checks that the lobby is still open.

| Topic | Decision |
|---|---|
| Queues in M1 | `system` only. `timers` arrives in M4 and `notifications` in M5. |
| Job definitions | One typed list of names and zod payloads, checked when adding and when processing |
| Duplicates | Fixed job IDs, e.g. `escalate-<lobbyId>-<wave>` (BullMQ refuses all-digit IDs and most IDs with colons) |
| Retries | 5 attempts with exponential backoff |
| Cleanup | Keep the last 1,000 completed and 5,000 failed, since BullMQ otherwise keeps them forever |
| Redis settings | `maxmemory-policy noeviction` (BullMQ requires it), `appendonly yes`, `appendfsync everysec` |
| Connections | Workers use `maxRetriesPerRequest: null`. Producers fail fast, so a Redis outage gives a quick clear error rather than a hung command. |
| Repeating work | `upsertJobScheduler`, safe to call on every startup |
| Shutdown | On `SIGINT` and `SIGTERM`: stop taking work, `worker.close()`, disconnect from Discord, close Postgres and Redis |

**Jobs in M1:**

- `system.sweep` runs every 60 seconds. It only logs for now, and M4 attaches the orphan-channel cleanup. It also repairs lost timers if Redis ever loses data.
- `system.test-message` powers `/admin test-job seconds:<n>`. The worker posts to the channel after the delay, proving the full path from command to Redis to worker to Discord.

**Done when:** a job fires after its delay, a job scheduled before a restart still fires after it, and a duplicate job ID doesn't run twice.

### Part E: Per-server configuration (2 h)

**Commands.** All are server only, limited to Manage Server, and the permission is checked again in the handler because admins can change command visibility in Discord.

| Command | Purpose |
|---|---|
| `/admin config view` | Show all settings |
| `/admin config lobby-channel <channel>` | Where lobby posts go |
| `/admin config not-playing-role <role>` | Opt-out role |
| `/admin config limits [empty-vc-minutes] [escalation-minutes] [hangout-cap] [squad-cap]` | Timers and caps |
| `/admin config notify-via <dm or channel>` | Default delivery |
| `/admin config timezone <zone>` | Default timezone |
| `/admin category add <kind> <category> <label>` | Add a place for temporary channels |
| `/admin category remove <category> [kind]` | Remove one |
| `/admin category list` | List them |
| `/admin check` | See Part G |

**Behaviour:**

- A settings row is created on `guildCreate` and backfilled at startup for servers joined while offline.
- `domain/guild-settings` validates values with zod, and the database constraints in Part C are the backstop.
- Adding a category first checks that the bot can actually manage channels there, and refuses with a clear reason if not.
- Settings are read from Postgres without a cache for now. A cache can come later if measurements call for it.

**Done when:** settings survive a bot restart, invalid values give a clear message, and a non-admin can't change anything.

### Part F: CI, Docker & logging (2 h)

**Docker:**

- Multi-stage `Dockerfile` on `node:24-alpine`, running as the non-root `node` user, with production dependencies only.
- `docker-compose.yml`:

| Service | Notes |
|---|---|
| `postgres` | Named volume, health check, port bound to `127.0.0.1` only |
| `redis` | Part D settings, named volume, health check, port bound to `127.0.0.1` only |
| `migrate` | Profile `app`. Runs once and exits. |
| `bot` | Profile `app`. Starts after `migrate` succeeds. Health check on `/healthz`. |

- Daily development: `docker compose up -d postgres redis`, then `npm run dev` on your machine for fast reloads.
- Full stack: `docker compose --profile app up --build`.

**CI** (`.github/workflows/ci.yml`, on every push and pull request), with Postgres and Redis service containers:

1. Install with `npm ci`
2. Format check, lint, type-check
3. Apply migrations, and fail if the schema changed without a generated migration
4. Unit and integration tests
5. Build the app and the Docker image (no pushing until M13)

**Logging:** JSON from `pino` in production and readable output in development. Every interaction log carries the server, user, command and an interaction ID. The token and connection strings are redacted. Message content is never logged.

**Done when:** CI is green on GitHub, and `docker compose --profile app up --build` gives a healthy bot from a clean checkout.

### Part G: Live checks of the risky assumptions (2 h)

These answer questions that affect M4 and M12, while changing course is still cheap.

**`/admin check`** reports, for the current server:

- Each missing bot permission, per server and per configured category
- Database and Redis status, and whether Presence and Member data are arriving
- Channel count against Discord's 500 limit, which game night planning will rely on

**`/admin check probe-vc:true`** runs a real end-to-end test:

1. Creates a locked voice channel in a configured category, with a user limit of 2 and access for the caller only.
2. Sends the caller the link by DM. If DMs are closed, it says so in its reply.
3. Deletes the channel after 2 minutes through a delayed job.

Tests run with it:

| Question | How it's answered |
|---|---|
| Can the second account see or join the channel? | Expected: no |
| Is Manage Roles really required? | Run it with and without that permission, then finalize the permission list |
| Does the link work from a DM? | Click it from the DM |
| Does deletion survive a restart? | Restart the bot during the 2 minutes |

**Watch Together** (`scripts/probe-watch-together`, time-boxed to 30 minutes): create a voice channel invite targeting the activity (`target_type: 2`). Record whether it works. If it doesn't, M12 uses the planned fallback of a voice channel with instructions. The probe confirms the activity's application ID at the time, not from memory.

**Results** go into `docs/milestones/M1-probe-results.md`.

**Done when:** every question above has a recorded answer, working or not.

### Hours

| Part | Original | This plan |
|---|---|---|
| A: Repository & TypeScript | 4 | 4 |
| B: Discord application & commands | 3 | 3 |
| C: Schema & migrations | 5 | 3 |
| D: Queue & scheduler | 4 | 4 |
| E: Per-server configuration | 2 | 2 |
| F: CI, Docker, logging | 2 | 2 |
| G: Live checks | 0 | 2 |
| **Total** | **20** | **20** |

## 7. Order of work

Each step is one commit, on a `milestone/m1-foundation` branch merged to `main` at the end.

1. Part A, project setup
2. Compose file for Postgres and Redis from Part F, so the rest has real services (confirms the untested items in section 3)
3. Part C, schema and migrations
4. Part D, queue and worker
5. Part B, Discord client, router and `/ping`
6. Part E, settings and `/admin` commands
7. Part G, `/admin check` and probes, with your test server
8. Rest of Part F: Dockerfile, CI, logging details
9. README and setup guide, then the full acceptance run

## 8. Testing

| Level | What's covered | Needs |
|---|---|---|
| Unit | Env validation, settings rules, custom ID parsing, router error handling, permission check logic | Nothing |
| Integration | Migrations, ID round trip, settings storage, delayed jobs, restart survival, duplicate job IDs | Postgres + Redis |
| Manual | The checklist in section 9, on the test server | Test bot, two accounts |

Business logic is kept out of the Discord handlers, so M1 doesn't build a fake Discord gateway. Handlers are checked in the manual run.

## 9. Deliverables & acceptance

**Deliverables:**

- Running bot with `/ping`, `/admin config`, `/admin category`, `/admin check`, `/admin test-job`
- Schema and migrations for `guild_settings` and `guild_category`
- Queue, worker, scheduler and the job conventions later milestones will follow
- `Dockerfile`, `docker-compose.yml`, `.env.example`
- GitHub Actions CI
- `README.md` and `docs/setup.md`, including the Discord application steps
- `docs/milestones/M1-probe-results.md`

**Acceptance checklist.** The first three come from the original plan.

| # | Check | How |
|---|---|---|
| 1 | Bot online in the test server | Status shows online, `/ping` answers |
| 2 | Settings can be saved and read | `/admin config` values survive a restart |
| 3 | A scheduled job fires after a delay | `/admin test-job seconds:30` posts after 30 seconds |
| 4 | A delayed job survives a restart | Restart during the delay; it still posts once |
| 5 | Commands work in DMs | `/ping` answers in a DM |
| 6 | Non-admins are blocked | Second account can't use `/admin` |
| 7 | Locked channel really is locked | Second account can't see or join the probe channel |
| 8 | Probe channel removes itself | Deleted after 2 minutes, even across a restart |
| 9 | Clean setup works | Following the README on a fresh clone gives a healthy bot |
| 10 | CI passes | Green on GitHub |
| 11 | No secrets in git | `.env` untracked, and the token doesn't appear in logs |
| 12 | Risky questions answered | Probe results document completed |

## 10. Decisions for your review

| # | Decision | My default | Blocks |
|---|---|---|---|
| 1 | GitHub repo owner, name and visibility | A **private** repo under your account, `AhmedBaher22/discord-game-lobby-bot`. You create it, or install `gh` and I can. | CI only |
| 2 | Keep the two plan PDFs out of git | Yes, they contain planning details and aren't needed to build. They're ignored but remain in the folder. | Nothing |
| 3 | Keep `/admin test-job` after M1 | Yes, it's a useful diagnostic, limited to admins | Nothing |
| 4 | Default `empty_vc_ttl_min` | 10, changeable per server, until the client answers | Nothing |

The client questions from the study (one server or three, the 7 vs 8 cap, whether trials are in scope, hosting) don't block M1. Settings make all of these changeable later.

## 11. Risks

| Risk | Likelihood | What happens then |
|---|---|---|
| BullMQ 6 or `ioredis` 6 misbehave at runtime (only type-checked so far) | Low | Found in step 2–4. Fall back to `ioredis` 5, which BullMQ also supports. |
| Docker 24 and Compose 2.19 on your machine are old | Low | Everything planned works on them. Update Docker Desktop if not. |
| Postgres 18 volume path differs from what's expected | Low | Found on first start. Costs minutes. |
| Bot can't lock channels with the planned permissions | Medium | This is why Part G exists. The permission list changes before M4 relies on it. |
| Watch Together can't be launched by a bot | Medium | M12 uses the fallback: voice channel plus instructions. |
| Discord or the second test account isn't ready | Medium | Steps 1–4 can proceed without them. Steps 5–7 wait. |
| 20 hours is tight given Part G and first-time Discord setup | Medium | Part F's Docker image work is the first to slip into contingency, not the tests. |

## 12. Sources

- [Discord: application commands](https://docs.discord.com/developers/interactions/application-commands)
- [Discord: gateway and intents](https://docs.discord.com/developers/events/gateway)
- [Discord: privileged intent types](https://support-dev.discord.com/hc/hi-in/articles/6207308062871-What-are-Privileged-Intents)
- [Discord: note to app developers on intent review](https://support-dev.discord.com/hc/articles/40281523410967)
- [Discord: permissions](https://docs.discord.com/developers/topics/permissions)
- [Discord: rate limits](https://docs.discord.com/developers/topics/rate-limits)
- [Discord: error codes](https://docs.discord.com/developers/topics/opcodes-and-status-codes)
- [BullMQ: job schedulers](https://docs.bullmq.io/guide/job-schedulers)
- [BullMQ: going to production](https://docs.bullmq.io/guide/going-to-production)
- [Node.js releases](https://nodejs.org/en/about/previous-releases)
- [actions/checkout releases](https://github.com/actions/checkout/releases), [actions/setup-node releases](https://github.com/actions/setup-node/releases)
