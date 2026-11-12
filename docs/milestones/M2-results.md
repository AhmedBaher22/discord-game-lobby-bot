# Milestone 2: Results

Automated checks recorded on 2026-11-04; live Discord checks run on 2026-11-12 on the test server, with two accounts.

**Status: complete, except the real IGDB import (check 9), which waits for IGDB keys from the client.** The catalog works fully without it, from the hand-checked list.

## Acceptance checklist

| # | Check | Result |
|---|---|---|
| 1 | Searching "league" gives League of Legends at 5 | Passed, live: Normal, Ranked Flex and ARAM at 5; Ranked Solo/Duo and Arena at 2 |
| 2 | A multi-mode game shows a mode dropdown | Passed, live: picking ARAM moved the ▶ marker and the dropdown selection |
| 3 | A 16-player mode resolves to 7 | Passed in tests, and live: World of Warcraft Raid showed "7 players (capped from 20)" and Battleground "7 players (capped from 10)" |
| 4 | Typos and short names work | Passed in tests: "lol", "cs", "wow", "r6", "valorent", "fortnight", "overwach". "legnds" offers both League of Legends and Apex Legends; with IGDB popularity the more played one leads. |
| 5 | Search works in DMs | Passed, live: in a DM, Raid showed 20 and Battleground 10, uncapped, with the DM note |
| 6 | An override affects one server only | Passed, live: Raid set to 8 showed "8 players (set by this server)" on the server and 20 in the DM; `overrides` listed it and `reset` removed it |
| 7 | A server's own game works | Passed, live: WoW Ascension appeared on the server marked "this server", not in the DM; `remove` deleted it |
| 8 | Non-admins can't change sizes | Passed, live: the second account could use `/game search` but wasn't offered `/admin` |
| 9 | The full import runs | **Pending: needs IGDB keys, which the client will provide (Twitch phone verification failed on our side).** Passed against a fake IGDB built from IGDB's documentation, including paging, retries and token refresh. |
| 10 | Hand-checked sizes survive imports | Passed in tests, including a full re-import with changed IGDB data |
| 11 | Search is fast | Passed: normal searches under 50 ms over 150,000 games; searches that need the typo pass under 150 ms (see Numbers) |
| 12 | IGDB is credited | Passed in tests: every card for an IGDB game carries "Game data: IGDB.com" |
| 13 | CI passes | Passed on the branch and on `main` |

## Numbers

| Measure | Value |
|---|---|
| Hand-checked list | 95 games, 143 modes, all drafted and none verified yet |
| Automated tests | 162 unit, 90 integration |
| Search over 150,000 games, on this PC (median) | Empty 0.9 ms, "a" 2.3 ms, "cs" 1.7 ms, "lol" 3.2 ms, "league" 6.4 ms, "legend" 8.3 ms |
| The same, when the typo pass runs | "legnds" 20 ms, "battle royal" 28 ms, no match at all 12 ms |
| CI runner | About 2.5 times slower than this PC; budgets of 50 ms and 150 ms leave room for that |

## Found and fixed during the milestone

| Problem | Fix |
|---|---|
| Milestone 1's `guild_settings` had three camelCase columns (`joinedAt`, `createdAt`, `updatedAt`) | Renamed to snake_case by migration `0002`, keeping their data |
| Drizzle's custom migration template has no trailing newline, so an appended statement lands on the comment line | Statements start on a new line, and a test checks the extension exists |
| Similarity operators made Postgres scan every row on some data (130 to 430 ms) | The main search uses only `LIKE`, and the typo pass turns off sequential scans for its own transaction |
| The typo pass ran after every search with fewer than 25 results | It runs only when nothing matched |
| On CI, an empty search took 62 ms and "a" 81 ms: `DESC` sorts put NULLs first, so the ranking index went unused | Index and queries both use `NULLS LAST`; short searches take their candidates in index order (now 0.9 ms and 2.3 ms) |
| Each search candidate was looked up a second time (about 1,500 lookups for "league") | Candidates carry their own columns |
| The limiter's timing test failed on Windows, whose timers step in about 15.6 ms | The test checks the computed waits on a frozen clock |
| Linking hand-checked games to IGDB by alias would pair Overwatch 2 with the 2016 Overwatch | Linking uses exact slug or name only, after the import, preferring the most popular match |
| The import tool would have crashed in the production image (pretty logs need a development package) | Logs follow `NODE_ENV` |
| Terminal tools showed stack traces for setup mistakes | They print one plain message |

## Still to do after Milestone 2

1. **The first real IGDB import**, when the client sends keys: add them to `.env`, run `npm run catalog:import -- --full`, and record the game count, duration, unlinked hand-checked games, and how IGDB's numbers look for popular games. The nightly refresh starts by itself once keys are set.
2. **Checking the drafted party sizes:** all 95 games in `data/catalog/curated.csv` are marked unverified. Someone who plays them should check them before launch.
