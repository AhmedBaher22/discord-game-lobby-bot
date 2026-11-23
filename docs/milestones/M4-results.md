# Milestone 4: Results

Automated checks recorded on 2026-11-24. Live Discord checks: pending.

## Acceptance checklist

| # | Check | Result |
|---|---|---|
| 1 | A lobby fills and a voice channel appears in the configured category | Passed in tests (fake Discord): one channel, in the first lobby category, user limit = lobby size. Live check pending. |
| 2 | Only lobby members can see and connect | Passed in tests: @everyone denied View Channel and Connect; exactly the members allowed. Live check pending. |
| 3 | The channel goes after the timer if nobody joins | Passed in tests. Live check pending. |
| 4 | The channel goes after the last person leaves | Passed in tests: 30 seconds after the last leave, never with someone inside. Live check pending. |
| 5 | Starting from the game list and the setup panel works | Live check pending |
| 6 | Two clicks can't oversell a lobby | Passed: 20 simultaneous joins on 5 places give exactly 5 members and one "filled"; the same person joining two lobbies at once gets one |
| 7 | A blocked person can't join, and isn't told why | Passed in tests, both directions and with any member; ignore doesn't block a join. Live check pending. |
| 8 | Start now, Cancel and expiry work | Passed in tests, including host handover. Live check pending. |
| 9 | Links arrive by DM, with a fallback | Passed in tests: closed DMs get one mention in the lobby channel. Live check pending. |
| 10 | In-game voice games get a text channel that stays while used | Passed in tests, including "Make a voice channel too". Live check pending. |
| 11 | Cleanup survives a restart | Passed in tests: no deletion without the bot's heartbeat; counts rebuilt at startup; the sweep deletes overdue channels. Live check pending. |
| 12 | CI passes | Passed on the branch (run 45279310348) |

## Numbers

| Measure | Value |
|---|---|
| Automated tests | 243 unit, 136 integration |

## Found during the milestone

| Finding | What was done |
|---|---|
| 30 of the 95 hand-checked games are marked "in-game voice", including Valorant, Counter-Strike 2, Fortnite, Apex Legends and Overwatch 2. With the brief's rule (a text channel instead of voice), their lobbies would get no voice channel. | Kept the rule as planned, and added a **Make a voice channel too** button in the text channel. The flags are drafted data for the client to confirm. |

## Still to do after Milestone 4

- Ask the client which games really should get a text channel instead of voice (the `ingame_voice` column of `data/catalog/curated.csv`).
