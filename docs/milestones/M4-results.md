# Milestone 4: Results

Automated checks recorded on 2026-11-24; live Discord checks run on 2026-11-27 on the test server, with two accounts (Ahmed_Baher22 and hala sakr).

**Status: complete.** Every acceptance check passed.

## Acceptance checklist

| # | Check | Result |
|---|---|---|
| 1 | A lobby fills and a voice channel appears in the configured category | Passed, live: a 2-place League of Legends Ranked Solo/Duo lobby filled and "League of Legends 1" appeared in Lobbies at 0/2 |
| 2 | Only lobby members can see and connect | Passed, live: @everyone denied View Channel and Connect; only the two members and the bot allowed. Discord always lets the Administrator role see every channel. |
| 3 | The channel goes after the timer if nobody joins | Passed, live: with the timer at 1 minute, an unused channel was deleted |
| 4 | The channel goes after the last person leaves | Passed, live: deleted about 30 seconds after disconnecting |
| 5 | Starting from the game list and the setup panel works | Passed, live: the game list's "Start a lobby for…" posted a WoW Ascension lobby; the setup panel's Start a lobby opened the game picker |
| 6 | Two clicks can't oversell a lobby | Passed in tests: 20 simultaneous joins on 5 places give exactly 5 members; the same person joining two lobbies at once gets one |
| 7 | A blocked person can't join, and isn't told why | Passed, live: after a block, joining gave only "You can't join this lobby." |
| 8 | Start now, Cancel and expiry work | Passed, live: Start now and Cancel refused for a non-host; started with 2 of 5; cancelled; host handed over when the host left; expired after 5 minutes |
| 9 | Links arrive by DM, with a fallback | Passed, live: DMs with a Join Voice card; with server DMs off, the member was mentioned in #lobbies instead |
| 10 | In-game voice games get a text channel that stays while used | Passed, live: Valorant got "valorant-1" with its intro; "Make a voice channel too" added "Valorant 1"; both went after the quiet timer |
| 11 | Cleanup survives a restart | Passed, live: the bot was stopped with someone in the channel, who left while it was down; on restart it reconciled the channel and deleted it 30 seconds later |
| 12 | CI passes | Passed on the branch and on `main` |

Also checked live: one open lobby per person ("You're already in another open lobby on this server"), the mode picker, `/lobby list`, `/lobby cancel`, `/admin check` showing category space and the lobby channel, and the relabelled ◀ Previous / Next ▶ buttons.

## Numbers

| Measure | Value |
|---|---|
| Automated tests | 245 unit, 137 integration |
| Time from the last Join to the channel link in a DM | About 1 to 2 seconds |

## Found and fixed during the milestone

| Finding | What was done |
|---|---|
| 30 of the 95 hand-checked games are marked "in-game voice", including Valorant, Counter-Strike 2, Fortnite, Apex Legends and Overwatch 2, so their lobbies get a text channel instead of voice | Kept the brief's rule and added a **Make a voice channel too** button in the text channel. The flags are drafted data for the client to confirm. |
| Live: a lobby's post still linked its channel after the channel was deleted, which Discord shows as "#unknown" | Deleting the channel now redraws the post: "The lobby has played; its channel has closed." |
| Live: `/admin config` still replied "Saved." The clearer wording from Milestone 3 was written and its wording tested, but the reply never used it | The reply now uses it ("Lobby channel set to #lobbies."), and a test checks the reply itself and fails on the old line |

Older DMs and fallback mentions keep showing "#unknown" for deleted channels; Discord draws any link to a deleted channel that way, and only the lobby post is kept up to date.

## Still to do after Milestone 4

- Ask the client which games really should get a text channel instead of voice (the `ingame_voice` column of `data/catalog/curated.csv`).
- Carried over: the first IGDB import when the client sends keys, the 95 drafted party sizes, and the ignore-versus-block and "Playing the same game" questions from Milestone 3.
