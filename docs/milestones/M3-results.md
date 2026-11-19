# Milestone 3: Results

Automated checks recorded on 2026-11-16; live Discord checks run on 2026-11-19 on the test server, with two accounts, in the server and in DMs.

**Status: complete.** Every acceptance check passed.

## Acceptance checklist

| # | Check | Result |
|---|---|---|
| 1 | A player adds games in DMs | Passed, live: `/games add` with autocomplete, and the panel's search box adding several games at once |
| 2 | Blocked pairs are excluded | Passed in tests (ignore and block, both directions, in `checkEligibility`, `excludedAmong`, `relationGraph` and `eligibleAmong`) and live: blocks and ignores set and removed from both accounts |
| 3 | A member with the "not playing" role is skipped | Passed in tests, including members whose server list hasn't loaded yet. Live: the role was set with `/admin config not-playing-role`, and the second account's settings said it gets no notices on that server. |
| 4 | Lists page and remove correctly | Passed, live: 30 games over 2 pages, ◀ and ▶, several removed at once (30 → 28 → 26) |
| 5 | Settings are saved and used | Passed, live: all four dropdowns saved, and the choices were kept after restarting the bot |
| 6 | Pause works | Passed, live: Pause 1h showed "until 05:07 (in an hour)"; Resume turned it off |
| 7 | Blocking is invisible to the other person | Passed, live: the second account blocked the main one by right-click, Apps, Block in lobbies; the main account saw nothing. `/block add` also works from a DM. |
| 8 | A server's own game is found from DMs by members only | Passed, live: WoW Ascension appeared in DM search as "Discord Bot Test Server only" and was added. That non-members can't see it is covered by tests, since the test setup has one server. |
| 9 | Presence detection works | Passed, live: "You're playing Valorant right now" with an Add button; with the setting on, Valorant was added as "added from what you played"; `presence:unmatched` listed "Totally Unknown Game" and "Notepad" with counts and no users |
| 10 | Export and delete work | Passed, live: the second account's export held only its own data; after deleting, a new export was empty |
| 11 | The setup panel works | Passed, live: posted with `/admin panel post` and pinned; its buttons open each member's own private panels |
| 12 | Eligibility is fast | Passed: 5,000 candidates under 100 ms (median of 5 runs) against the real Postgres, with lists, relations, mutes and profiles loaded |
| 13 | CI passes | Passed on the branch and on `main` |

## Numbers

| Measure | Value |
|---|---|
| Automated tests | 220 unit, 110 integration |
| One bulk query over 5,000 people, IDs sent one by one | 22 to 45 ms |
| The same with one array parameter | 6 to 10 ms |
| Member list load on the test server at startup | 4 members in about 190 ms |

## Found and fixed during the milestone

| Problem | Fix |
|---|---|
| Checking 5,000 candidates missed its 100 ms budget when other test files ran at the same time: each query sent 5,000 separate parameters | Discord IDs go to Postgres as one array parameter (`anySnowflake`), 3 to 4 times faster |
| A panel edit could lose Discord's layout flag | Every edit repeats it (`panelUpdate`) |
| Live: `/admin config not-playing-role` sent without picking a role cleared the setting, but the reply only said "Saved." | The reply now says the setting was set, or that it was cleared because nothing was picked (the same for the lobby channel) |
| Live: "Paused for 1 hours." | "1 hour" |

## Open notes

- Once during the live run, just before a restart, the terminal showed a "Something went wrong (code 443ea896)" reply that could not be delivered. The original error lines were no longer available, and it did not happen again in the rest of the run. If it reappears, the lines above that message give the cause.
- `/block add` works in DMs, so the plan's fallback of blocking only from a server isn't needed.

## Still to do after Milestone 3

- Ask the client: the difference between ignore and block, and whether someone shown as "Playing" a game should still hear about lobbies for that same game (today: no, unless they choose "lobbies for that game only").
- Carried over from Milestone 2: the first IGDB import when the client sends keys, and checking the 95 drafted party sizes.
