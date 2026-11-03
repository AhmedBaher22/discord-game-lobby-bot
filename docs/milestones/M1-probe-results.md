# Milestone 1: Live check results

Run on the test server on 2026-11-03, with a second Discord account.

| Question | Result | Consequence |
|---|---|---|
| Can a second account see or join the locked channel? | **No.** It doesn't appear for them. | Permission overwrites work as the lock M4 will rely on. |
| Does the link work from a DM? | **Yes.** It opens the channel, and Discord shows a Join Voice card. | DM links are a workable way to send players to their channel. |
| Is the probe channel deleted after 2 minutes? | **Yes.** | Timed deletion works end to end. |
| Does deletion survive a bot restart? | **Yes.** The bot was force-killed with a channel deletion and a message both due in 20 seconds, and stayed down past that time. Nothing fired while it was down. After the restart, the channel was deleted and the message posted exactly once. | Timers can be trusted across crashes. |
| Is Manage Roles required? | **Not to create a locked channel.** With it turned off, the channel was created and stayed hidden from the second account. Discord's docs do require it to change the overwrites of an existing channel. | Keep it in the invite for features that add people to existing channels (watch parties, hangouts, backup squad members). Category checks no longer require it, so lobbies don't depend on it. Those later features must handle it being absent. |
| Can a bot launch Watch Together? | **Yes.** An invite with `target_type: 2` and application ID `880218394199220334` started the activity in the voice channel, and a video played. | M12 can use this directly. Each person authorizes the activity with Discord the first time. Keep the voice channel plus instructions as a fallback, since the application ID isn't documented as stable. |

## Other checks on live Discord

| Check | Result |
|---|---|
| `/ping` in a server | Pong, with database and Redis OK |
| `/ping` in a DM | Pong, with database and Redis OK. It must be picked from the popup, because typed text that skips the popup is just a message. |
| Settings saved and read back | The empty-channel timer changed to 20 and is stored |
| Non-admin can't use `/admin` | Confirmed from the second account |
| Delayed job posts to a channel | `/admin test-job seconds:30` posted after 30 seconds |
| Gateway data | Member and presence data both arriving |

## Worth knowing for later milestones

- **Deleted channels show as "unknown".** Old DM links to a removed channel display that way in Discord. It's harmless, but M4's wording shouldn't rely on those links staying meaningful.
- **Commands typed into the terminal do nothing.** `npm run dev` restarts the bot on Enter. The setup guide now says so.
