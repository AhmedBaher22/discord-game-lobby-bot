# Milestone 3: Results

Automated checks recorded on 2026-11-16. Live Discord checks: pending.

## Acceptance checklist

| # | Check | Result |
|---|---|---|
| 1 | A player adds games in DMs | Pending live check |
| 2 | Blocked pairs are excluded | Passed in tests: ignore and block, both directions, in `checkEligibility`, `excludedAmong`, `relationGraph` and `eligibleAmong` |
| 3 | A member with the "not playing" role is skipped | Passed in tests, including members whose server list hasn't loaded yet. Live check pending. |
| 4 | Lists page and remove correctly | Passed in tests: pages of 25, a page that no longer exists is clamped, the 200-game cap never half-adds. Live check pending. |
| 5 | Settings are saved and used | Passed in tests. Live check pending. |
| 6 | Pause works | Passed in tests: 1, 3, 8 and 24 hours only, and resume. Live check pending. |
| 7 | Blocking is invisible to the other person | Pending live check. Lists show only the entries a person set (tested). |
| 8 | A server's own game is found from DMs by members only | Passed in tests: a DM search covers the servers someone shares with the bot, and adding another server's game is refused. Live check pending. |
| 9 | Presence detection works | Passed in tests: Discord spellings ("VALORANT", "Overwatch® 2", "csgo") match the catalog; repeats from other servers are skipped. Live check pending. |
| 10 | Export and delete work | Passed in tests: the export holds only the person's own data; after a delete nothing with their ID remains except blocks others set against them. Live check pending. |
| 11 | The setup panel works | Pending live check |
| 12 | Eligibility is fast | Passed: 5,000 candidates under 100 ms (median of 5 runs) against the real Postgres, with lists, relations, mutes and profiles loaded |
| 13 | CI passes | Passed on the branch (run 43778503008) |

## Numbers

| Measure | Value |
|---|---|
| Automated tests | 217 unit, 110 integration |
| One bulk query over 5,000 people, IDs sent one by one | 22 to 45 ms |
| The same with one array parameter | 6 to 10 ms |
| Member list load on the test server at startup | 4 members in 179 ms |

## Found and fixed during the milestone

| Problem | Fix |
|---|---|
| Checking 5,000 candidates missed its 100 ms budget when other test files ran at the same time: each query sent 5,000 separate parameters | Discord IDs go to Postgres as one array parameter (`anySnowflake`), 3 to 4 times faster |
| A panel edit could lose Discord's layout flag | Every edit repeats it (`panelUpdate`) |

## Still to do after Milestone 3

- Ask the client: the difference between ignore and block, and whether someone shown as "Playing" a game should still hear about lobbies for that same game.
