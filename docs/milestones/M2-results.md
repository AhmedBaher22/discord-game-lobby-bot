# Milestone 2: Results

Recorded on 2026-11-04. "Pending" means not yet run.

## Acceptance checklist

| # | Check | Result |
|---|---|---|
| 1 | Searching "league" gives League of Legends at 5 | Passed in tests. Live in Discord: pending |
| 2 | A multi-mode game shows a mode dropdown | Passed in tests. Live in Discord: pending |
| 3 | A 16-player mode resolves to 7 | Passed in tests (any mode above the cap is capped, shown as "capped from 16") |
| 4 | Typos and short names work | Passed in tests: "lol", "cs", "wow", "r6", "valorent", "fortnight", "overwach". "legnds" offers both League of Legends and Apex Legends; with IGDB popularity the more played one leads. |
| 5 | Search works in DMs | Passed in tests. Live in Discord: pending |
| 6 | An override affects one server only | Passed in tests. Live in Discord: pending |
| 7 | A server's own game works | Passed in tests. Live in Discord: pending |
| 8 | Non-admins can't change sizes | Same permission check as M1's `/admin`. Live in Discord: pending |
| 9 | The full import runs | **Pending: needs IGDB keys.** Passed against a fake IGDB built from IGDB's documentation, including paging, retries and token refresh. |
| 10 | Hand-checked sizes survive imports | Passed in tests, including a full re-import with changed IGDB data |
| 11 | Search is fast | Passed: every query under 50 ms over 150,000 games |
| 12 | IGDB is credited | Passed in tests: every card for an IGDB game carries "Game data: IGDB.com" |
| 13 | CI passes | See the branch on GitHub |

## Numbers

| Measure | Value |
|---|---|
| Hand-checked list | 95 games, 143 modes, all drafted and none verified yet |
| Automated tests | 161 unit, 89 integration |
| Search over 150,000 games | Under 50 ms for every tested query, including the typo pass |

## Found and fixed during the milestone

| Problem | Fix |
|---|---|
| Milestone 1's `guild_settings` had three camelCase columns (`joinedAt`, `createdAt`, `updatedAt`) | Renamed to snake_case by migration `0002`, keeping their data |
| Drizzle's custom migration template has no trailing newline, so an appended statement lands on the comment line | Statements start on a new line, and a test checks the extension exists |
| Similarity operators made Postgres scan every row on some data (130 to 430 ms) | The main search uses only `LIKE`, and the typo pass turns off sequential scans for its own transaction |
| The typo pass ran after every search with fewer than 25 results | It runs only when nothing matched |
| Linking hand-checked games to IGDB by alias would pair Overwatch 2 with the 2016 Overwatch | Linking uses exact slug or name only, after the import, preferring the most popular match |
| The import tool would have crashed in the production image (pretty logs need a development package) | Logs follow `NODE_ENV` |
| Terminal tools showed stack traces for setup mistakes | They print one plain message |

## Still to verify live

1. The first real IGDB import: game count, duration, which hand-checked games link, and how IGDB's numbers look for popular games.
2. In Discord: `/game search` in a server and a DM, the mode dropdown, `/admin game set-size` seen from a second server or a DM, a server game, and a non-admin refused.
