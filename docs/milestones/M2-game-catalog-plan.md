# Milestone 2: Game Catalog Hub (Implementation Plan)

| | |
|---|---|
| **Status** | Complete, except the real IGDB import, which waits for the client's IGDB keys. See the [results](M2-results.md). |
| **Branch** | `milestone/m2-game-catalog`, created from `main` and pushed to GitHub |
| **Budget** | 22 hours planned against 20 in the original plan. Section 11 has the options. |
| **Result** | Every multiplayer game is searchable, and the bot knows each game's party size per mode, per server |
| **Next milestone** | M3: player game lists, notification settings, ignore and block |

## 1. What this milestone delivers

At the end of M2, anyone can search for a game and see its party size, and admins can correct a size or add their own games:

- **A central game catalog** imported from IGDB: names, covers, alternative names, release year, popularity and Steam IDs. It refreshes nightly.
- **A hand-checked list of party sizes**, kept as a spreadsheet file in the repo, with the most-played games drafted in this milestone. IGDB can't supply these (section 3).
- **One rule that decides a party size:** a server override, then the hand-checked list, then an estimate from IGDB, all capped at the server's squad cap. Every size shows where it came from.
- **Fast, typo-tolerant search** in Discord's autocomplete, in servers and in DMs. "lol", "cs", "elden", "valorent" and "pokemon" all find the right game.
- **`/game search`:** shows a game's card with each mode and its party size, and a mode dropdown for games with several modes. The dropdown is a reusable piece that M4 lobbies will use.
- **Per-server control:** `/admin game set-size` overrides a size on one server only. `/admin game add` creates a server's own game, such as the client's "WoW Ascension" private server, which no public database lists.

**Not in M2:** personal game lists and DM setup (M3), lobbies (M4), and Steam linking (M12). M2 does store Steam IDs, so M12 can map someone's Steam library onto the catalog.

## 2. Changes from the original plan

| # | Original plan | This plan | Why |
|---|---|---|---|
| 1 | IGDB supplies player counts; seed 300 games in 2 h | **A hand-checked list is the source of truth. IGDB only fills gaps, marked as estimates. About 100 games are drafted in 4 h.** | IGDB's numbers are whole-match counts per platform, so League of Legends would come out as 10, or 7 after the cap, not 5. Checking 300 games by hand doesn't fit in 2 hours. |
| 2 | `/admin game set-size` edits the catalog | **Overrides apply to one server only. The shared catalog changes through the reviewed list in git.** | The bot is multi-server. One server's admin must not change sizes for every other server. |
| 3 | No custom games | **`/admin game add` creates games for one server** | The client's raid use case is "WoW Ascension", a private server no public database lists. |
| 4 | A mode per IGDB multiplayer record | **Modes come from the hand-checked list. Uncurated games get one "Standard" mode.** | IGDB's multiplayer records are per platform (PC, PS5), not per game mode (Ranked, Duos). |
| 5 | Trigram search | **Three-stage search: prefix for 1-2 letters, then main search, then a typo-tolerant pass** | Tested: 1-2 letter searches took 350-500 ms over 150,000 games with plain trigram, and 2-9 ms with the prefix stage |
| 6 | Not mentioned | **IGDB attribution on game cards; terms check with the client** | IGDB's FAQ asks commercial users for a partnership and visible credit to IGDB.com |
| 7 | Not mentioned | **Popularity from Steam 24-hour peak players and IGDB visits** | Ranks search results by what people actually play, and picks which games to check by hand first |

## 3. Research findings

### IGDB, from its own documentation

Read in a browser on 2026-11-04, because the docs block automated fetching.

| Topic | Finding | Effect on the design |
|---|---|---|
| Access | Needs a Twitch account with two-factor authentication and an app registered in the Twitch developer console | You create it (section 4) |
| Authentication | Client-credentials token from `id.twitch.tv`, with no refresh token. The docs show about 58 to 65 days of life. | Cache the token in Redis, and get a new one before expiry or on a 401 |
| Rate limit | 4 requests per second and 8 open requests; going over returns 429 | A small built-in limiter |
| Page size | Up to 500 results per request | Paging by ID |
| Party data | `multiplayer_modes` has `onlinemax`, `onlinecoopmax`, `offlinemax` and others, **per platform**. There's no party size and no named modes. | Sizes come from the hand-checked list, and IGDB only gives estimates |
| Game type | `game_type` replaces the deprecated `category`: main game, remake, remaster, expansion and others. `version_parent` marks editions. | Import main games, standalone expansions, remakes, remasters and expanded games. Skip editions, DLC and bundles. |
| Game modes | `game_modes` lists modes such as Multiplayer and Co-operative by ID | Import only multiplayer-capable games. The IDs are checked by name at import. |
| Popularity | "PopScore" offers IGDB visits, want-to-play, playing, played, **Steam 24hr Peak Players**, Steam reviews and Twitch hours watched | Rank by Steam peak players and IGDB visits. The type IDs are looked up by name. |
| Steam IDs | `external_games` gives each game's ID on Steam and other stores | Store the Steam app ID now, for M12 |
| Images | `https://images.igdb.com/igdb/image/upload/t_{size}/{image_id}.jpg`, where `cover_big` is 264 x 374. Removed images stay for 30 days. | Store only the image ID and build the URL |
| Caching | "Yes. In fact, we prefer if you store and serve the data" | A local copy, refreshed nightly |
| Commercial use | Free, with a partnership that requires visible credit to IGDB.com | Credit on every card. The client should email partner@igdb.com if the bot will make money. |

### Search, tested on the real Postgres 18 with 150,000 games

| Query | Plain trigram search | Planned design |
|---|---|---|
| `league` | League of Legends first, 0.6 ms | Same |
| `lol`, `wow`, `cs`, `cod` | Found through aliases | Same |
| `pokemon` (game is "Pokémon Unite") | Found, accents removed by the bot first | Same |
| `valo` | Valorant first | Same |
| `cs`, `a` (1-2 letters) | **356 ms and 502 ms** | Prefix and alias stage: 2-9 ms |
| `legnds` (typo) | **No results** | Typo pass at threshold 0.5 finds League of Legends first, up to 75 ms |
| `valorent`, `fortnight`, `overwach` | Not tried | Found by the typo pass, about 1 ms |

All of these are far inside Discord's 3-second limit. Popularity breaks ties, so the famous game wins over obscure ones.

### Database toolkit, tested

| Check | Result |
|---|---|
| Drizzle generates the trigram and prefix indexes | Yes |
| The search extension can be created by the app's database user | Yes. `pg_trgm` is a trusted extension, so managed hosting won't need superuser rights. |
| **Drizzle's custom migration template** | **It has no trailing newline. A `CREATE EXTENSION` line added carelessly lands on the comment line and is silently ignored.** Caught in testing, and the migration will be checked by a test. |

### Discord limits

| Limit | Value | Effect |
|---|---|---|
| Autocomplete choice name and value | 1 to 100 characters | Long names are shortened. The value is the game's ID. |
| Autocomplete gets the other options already filled in | Yes | The mode option can list the chosen game's modes |
| Typed text that skips the popup | Arrives as plain text, not an ID | The command falls back to the best search match, or says nothing matched |
| Select menu options | 25 at most | Enough for modes |

### Not checked yet

| Question | When it gets answered |
|---|---|
| How many multiplayer games IGDB holds, and how long the first import takes | First import (Part C), needs your IGDB keys |
| What IGDB's numbers look like for the top games | First import |
| Whether the popularity type names are exactly as the docs list them | First import; the importer fails clearly if not |

## 4. What I need from you

| # | Item | Details | Blocks |
|---|---|---|---|
| 1 | **IGDB keys** | Sign in to Twitch, turn on two-factor authentication, then at dev.twitch.tv/console register an app (any name, OAuth redirect `http://localhost`, category "Application Integration", client type "Confidential"). Put the Client ID and a new Client Secret in `.env` as `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET`. Not in chat. | Parts C and D |
| 2 | **Client's top games** | Ask the client which games their communities play most. Those get checked first. | Part D's selection, not its tooling |
| 3 | **7 or 8** | The client question from M1. The default is cap at 7, and the list can exempt a mode. | Nothing; it's a data change later |
| 4 | **Will the bot make money?** | If yes, the client emails partner@igdb.com. The credit to IGDB is built in either way. | Nothing in M2 |
| 5 | **Checking the drafted sizes** | I draft about 100 games' modes and party sizes from general knowledge. A person who plays them should check them. The list is a spreadsheet, so the client can help. | Launch, not M2 |

## 5. How a party size is decided

This is the core of the milestone. One pure function decides every size, so M4 lobbies, M9 game nights and M12 watch parties all agree.

**Where a mode's base size comes from, best first:**

| Source | Example | Shown to users as |
|---|---|---|
| Hand-checked list | League of Legends, Ranked: 5 | The size |
| IGDB co-op maximum | A co-op game listing 4 online co-op players | The size |
| IGDB whole-match maximum, only when it's at or below the cap | A 4-player party game | The size |
| None of the above | A 10-player game with no hand-checked entry | "About 7 (estimated)", using the server's cap |

**Then, for a given server:**

1. A **server override** wins outright, between 2 and 99. It isn't capped, because an admin chose it deliberately, for example an 8-person raid.
2. Otherwise the size is **capped at the server's squad cap**, 7 by default. A 16-player game becomes 7, as the brief says.
3. A mode marked **cap-exempt** in the hand-checked list skips the cap. This is how "an 8-player game stays 8" works if the client wants it.
4. The result never exceeds 99, Discord's voice channel limit.

The function returns the size plus its source and flags (capped, estimated, overridden), so cards can show "5", "7 (capped from 16)" or "about 7 (estimated)".

**In DMs** there is no server, so `/game search` shows the base size and notes that a server may lower it.

## 6. Data model

New tables, added by this milestone's migrations:

```text
game
  id                 serial      PK
  igdb_id            int         NULL, unique         (NULL for a server's own games)
  guild_id           snowflake   NULL, FK guild_settings, cascade   (set only for a server's own games)
  name, slug         text
  search_name        text        lowercase, accents and punctuation removed; trigram and prefix indexes
  cover_image_id     text        NULL
  release_year       int         NULL
  popularity         real        default 0; indexed, highest first
  steam_app_id       int         NULL                 (for M12)
  has_ingame_voice   boolean     default false        (for M4's text channel decision)
  curated            boolean     default false        (true when the hand-checked list covers it)
  igdb_updated_at, created_at, updated_at
  CHECK: a game is from IGDB or from a server, never both

game_alias
  game_id FK cascade, alias text, search_alias text, source (igdb | curated)
  UNIQUE (game_id, search_alias); trigram and prefix indexes

game_mode
  id serial PK, game_id FK cascade
  name               text        "Standard" when a game has one mode
  party_size         int         NULL means estimated, so use the server cap; CHECK 1..100
  size_source        enum        curated | igdb_coop | igdb_total | estimated | custom
  cap_exempt         boolean     default false
  is_default         boolean;    position int
  UNIQUE (game_id, lower(name))

guild_mode_override
  guild_id FK guild_settings, game_mode_id FK, cascade on both
  party_size 2..99, updated_by snowflake, updated_at
  PRIMARY KEY (guild_id, game_mode_id)

catalog_import_run
  id, kind (full | incremental | curated), status (running | ok | failed)
  started_at, finished_at, games_upserted, error
```

`pg_trgm` is enabled by its own migration, with a test that the extension exists.

**The hand-checked list** lives in `data/catalog/curated.csv`, so it can be edited in Excel or Google Sheets and reviewed in pull requests:

```text
igdb_id,game,mode,party_size,cap_exempt,default,ingame_voice,aliases,notes
115,League of Legends,Ranked,5,false,true,false,lol,
115,League of Legends,ARAM,5,false,false,false,,
```

CI checks the file on every push: known columns, sizes from 1 to 100, one default mode per game, and no duplicate modes.

## 7. Work breakdown

### Part A: Schema, migrations and name matching (2 h)

1. Migrations: the `pg_trgm` extension, then the five tables in section 6, with checks and indexes.
2. `normalizeName()`: lowercase, remove accents, turn punctuation into spaces, collapse spaces. "Pokémon", "Counter-Strike" and "PLAYERUNKNOWN'S" all become searchable.
3. Domain module `src/domain/catalog/`, with no Discord imports, as in M1.

**Done when:** migrations apply to an empty database and re-run cleanly, the extension test passes, and normalisation tests cover accents, punctuation and casing.

### Part B: IGDB client (3 h)

1. `src/integrations/igdb/`: get a token, cache it in Redis until a day before it expires, and refresh once on a 401.
2. Limiter: at most 4 requests per second and 8 in flight. Retry on 429 and 5xx with growing delays.
3. Typed queries, with responses validated by zod, so an IGDB change fails loudly rather than storing nonsense.
4. Reads `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET`, which are optional. Without them, importing is switched off and logged once, and everything else works.

**Done when:** tests against recorded IGDB responses pass, the limiter test never exceeds 4 per second, and a 401 leads to exactly one refresh.

### Part C: Importer and nightly refresh (4 h)

1. **Full import:** multiplayer-capable games (Multiplayer, Co-operative, MMO, Battle Royale) of the types in section 3, with editions skipped. Paged by ID, 500 at a time. Each game brings its alternative names, cover, release year, Steam ID and multiplayer records.
2. **IGDB size estimate** for each uncurated game, following section 5.
3. **Popularity:** Steam 24-hour peak players and IGDB visits, each turned into a rank, keeping the better of the two. Fortnite isn't on Steam, so visits keep it ranked.
4. **Never overwrite hand-checked data:** a curated game keeps its modes and sizes. Only its name, cover and popularity refresh.
5. **Nightly incremental refresh:** a scheduled job in the worker at 04:00 UTC fetches games IGDB changed since the last run, plus popularity. It's safe to run twice.
6. Each run is recorded in `catalog_import_run`.
7. Command: `npm run catalog:import [-- --full]`.

**Done when:** the full import runs against real IGDB, and the game count and duration are recorded. Running it twice changes nothing. A curated game survives an import unchanged.

### Part D: Hand-checked list (4 h)

1. The CSV format above, a zod check run in CI, and `npm run catalog:curated` to apply it, wrapped in a transaction.
2. `npm run catalog:review-export -- --top 300` writes the most popular uncurated games with IGDB's numbers, so the next games to check are obvious.
3. **Drafting:** about 100 of the most popular multiplayer games, led by the client's list, with modes, party sizes, voice chat and common aliases. Marked in `notes` as drafted until a person confirms them.

**Done when:** the CSV passes CI, applying it twice changes nothing, and League of Legends, Counter-Strike 2, Fortnite and Valorant resolve to their real party sizes.

### Part E: Search and autocomplete (2 h)

1. The three-stage search from section 3, with popularity breaking ties, returning up to 25 results.
2. In a server: global games plus that server's own games. In DMs: global games only.
3. A shared autocomplete handler that any command can use. Choice names are trimmed to 100 characters, and values are game IDs.
4. Typed text that skipped the popup falls back to the best match, or replies that nothing matched.

**Done when:** the ranking tests in section 9 pass against a database seeded with test data, and search stays under 50 ms over 150,000 games.

### Part F: Size rules, overrides and server games (3 h)

1. `resolvePartySize()` as section 5 describes, as a pure function with table-driven tests.
2. Overrides and server games in the domain layer, checked against the server they belong to.
3. Commands, all requiring Manage Server and checked again in the handler, as in M1:

| Command | Purpose |
|---|---|
| `/admin game set-size game mode size` | Override one mode's size on this server |
| `/admin game reset game [mode]` | Remove this server's overrides for a game |
| `/admin game overrides` | List this server's overrides |
| `/admin game add name size [mode] [ingame-voice]` | Create a game for this server only |
| `/admin game add-mode game mode size` | Add a mode to one of this server's games |
| `/admin game remove game` | Delete one of this server's games |

The `game` options use autocomplete. The `mode` option suggests the chosen game's modes.

**Done when:** an override changes the size on one server and not another, one server's games never appear on another, and non-admins are refused.

### Part G: `/game search` card and mode dropdown (2 h)

1. `/game search game`, in servers and DMs. The card shows the cover, name, year, and each mode with its size and source, such as "5", "7 (capped from 16)" or "about 7 (estimated)". The footer credits IGDB.com.
2. Games with several modes get a dropdown. Picking a mode updates the card to that mode's size for this server. The dropdown is built as a reusable piece for M4.
3. The dropdown's ID only identifies the game; everything is re-read from the database, as M1's rules require.

**Done when:** searching "league" shows League of Legends with its modes at 5, the dropdown switches modes, and the card works in a DM.

### Part H: Live checks and acceptance (2 h)

The first real import, then the acceptance list in section 10 on the test server, from both accounts.

### Hours

| Part | Hours |
|---|---|
| A: Schema, migrations and name matching | 2 |
| B: IGDB client | 3 |
| C: Importer and nightly refresh | 4 |
| D: Hand-checked list | 4 |
| E: Search and autocomplete | 2 |
| F: Size rules, overrides and server games | 3 |
| G: `/game search` card and mode dropdown | 2 |
| H: Live checks and acceptance | 2 |
| **Total** | **22** (original plan: 20) |

## 8. Commands added

| Command | Who | Where |
|---|---|---|
| `/game search` | Everyone | Servers and DMs |
| `/admin game ...` (6 subcommands) | Manage Server | Servers |
| `npm run catalog:import [-- --full]` | You | Terminal |
| `npm run catalog:curated` | You | Terminal |
| `npm run catalog:review-export -- --top 300` | You | Terminal |

`commands:deploy` needs to run once after M2, because `/game` is new and `/admin` changes.

## 9. Order of work and testing

**Order**, one commit per step:

1. Part A: schema and name matching
2. Part B: IGDB client, against recorded responses
3. Part C: importer, then the first real import with your keys
4. Part E: search, tested on the imported data
5. Part F: size rules, overrides and server games
6. Part G: card and dropdown
7. Part D: drafting the list, now ranked by real popularity
8. Part H: live checks, then merge to `main`

**Tests:**

| Level | What's covered |
|---|---|
| Unit | Name matching, size resolution (every row of section 5), IGDB response mapping, the limiter, CSV checks, card text length, custom ID parsing |
| Integration (real Postgres and Redis) | Migrations and the extension; import twice with no changes; curated data never overwritten; search ranking and speed; overrides and server games kept to their own server; token caching |
| Search ranking cases | "league" gives League of Legends; "lol", "cs" and "wow" use aliases; "a" stays fast; "legnds", "valorent" and "fortnight" are found; "pokemon" finds "Pokémon"; a server's own game appears only in that server |
| Live | First import against real IGDB; autocomplete in a server and a DM; the dropdown; an override seen from two servers or contexts |

## 10. Deliverables and acceptance

**Deliverables:**

- The catalog tables and migrations
- The IGDB client, importer and nightly refresh
- `data/catalog/curated.csv` with about 100 drafted games, plus its CI check
- Search with autocomplete
- `/game search` with the mode dropdown
- `/admin game` with six subcommands
- `catalog:import`, `catalog:curated` and `catalog:review-export`
- Updated README, setup guide and admin command list
- `docs/milestones/M2-results.md` with the import numbers and live results

**Acceptance.** The first three come from the original plan:

| # | Check | How |
|---|---|---|
| 1 | Searching "league" gives League of Legends at 5 | `/game search` in the test server |
| 2 | A multi-mode game shows a mode dropdown | `/game search` for a multi-mode game, then pick a mode |
| 3 | A 16-player game resolves to 7 | A test, plus a live game with a large team |
| 4 | Typos and short names work | "legnds", "lol" and "cs" |
| 5 | Search works in DMs | `/game search` in a DM with the bot |
| 6 | An override affects one server only | Set a size, then check it in a DM or a second server |
| 7 | A server's own game works | `/admin game add name:WoW Ascension size:7`, then find it; it's absent elsewhere |
| 8 | Non-admins can't change sizes | Second account |
| 9 | The full import runs | Count and duration recorded; a second run changes nothing |
| 10 | Hand-checked sizes survive imports | A curated game is unchanged after an import |
| 11 | Search is fast | Under 50 ms in the timing test at 150,000 games |
| 12 | IGDB is credited | Visible on every game card |
| 13 | CI passes | Green on GitHub, including the CSV check |

## 11. Decisions for your review

| # | Decision | My default | Alternatives |
|---|---|---|---|
| 1 | **22 hours against 20** | Take 2 hours from contingency | Draft 50 games instead of 100 (saves about 2 h), or move server games to M3 (saves about 1.5 h, but the client's raid case waits) |
| 2 | How many games to draft | About 100, the client's list first, then by popularity | 50, or 300 over later milestones |
| 3 | Who checks drafted sizes | You and the client, using the spreadsheet | Treat drafts as final (not recommended) |
| 4 | Admin overrides above the squad cap | Allowed, between 2 and 99 | Cap them too |
| 5 | Shared catalog changes | Through the CSV in git only | Add a bot-owner Discord command later |
| 6 | Server games in DMs | Not shown in M2; M3 decides | Show the games of every server the user is in |
| 7 | Uncurated games | Shown as "about 7 (estimated)" | Hide them until checked (fewer games, but none wrong) |

## 12. Risks

| Risk | Likelihood | What happens then |
|---|---|---|
| Drafted sizes are wrong for some games | Medium | They're marked as drafts, the review sheet surfaces them, and admins can override per server today |
| IGDB data is thinner than expected for popular games | Medium | Curated entries cover the top games; estimates are labelled |
| The first import is much larger or slower than expected | Low | Paging and limits handle size. Duration is recorded, and the nightly run is incremental. |
| The IGDB popularity type names differ from the docs | Low | The importer stops with a clear message; the ranking falls back to IGDB visits only |
| IGDB terms change, or the client needs a commercial agreement | Low | The credit is already there, and stored data can be kept under the FAQ's terms |
| Your IGDB keys arrive late | Medium | Parts A, B, E, F and G proceed on recorded data; C, D and H wait |
| Drizzle's custom migration traps another statement | Low | A test confirms the extension exists after migrating |

## 13. Sources

- [IGDB API documentation](https://api-docs.igdb.com/): rate limits, authentication, the Game, Multiplayer Mode, External Game, Popularity and Image sections, Partnership and FAQ
- [Twitch: getting OAuth tokens](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/)
- [Discord: application commands](https://docs.discord.com/developers/interactions/application-commands)
- [IGDB on Wikipedia](https://en.wikipedia.org/wiki/IGDB), for the background on free commercial use
- [Twitch developer forum: commercial use of the IGDB API](https://discuss.dev.twitch.com/t/commercial-use-of-igdb-api/23567)
- Search and migration tests: run on this project's Postgres 18 container on 2026-11-04
