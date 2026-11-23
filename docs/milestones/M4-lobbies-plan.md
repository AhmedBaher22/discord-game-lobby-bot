# Milestone 4: Lobbies and Temporary Voice Channels (Implementation Plan)

| | |
|---|---|
| **Status** | Implemented on the branch; live checks with you next. Results go in [M4-results.md](M4-results.md). |
| **Branch** | `milestone/m4-lobbies`, created from `main` and pushed to GitHub |
| **Budget** | 23 hours planned against 20 in the original plan. Section 12 has the options. |
| **Result** | A member starts a lobby for one of their games, others join with a button, and when it fills everyone gets a private voice channel capped at the party size, which cleans itself up |
| **Next milestone** | M5: notifications (telling the right people that a lobby opened) |

## 1. What this milestone delivers

At the end of M4, the full small-lobby flow works end to end on a server:

- **Starting a lobby, three ways:** `/lobby start`, a **Start a lobby** dropdown on the game list panel, and a **Start a lobby** button on the pinned setup panel. This answers the client's question about a "start lobby" button.
- **The lobby post:** a message in the server's lobby channel showing the game, mode, host, who has joined and how many places are left, with **Join**, **Leave**, **Start now** and **Cancel** buttons.
- **Safe joining:** places can't be oversold when people click at the same moment, someone in a block with any member can't join (and isn't told why), and nobody is in two open lobbies on one server.
- **The private voice channel:** when the lobby fills, the bot creates a voice channel in the admin's chosen category, named like "Valorant 1", capped at the party size and locked so only lobby members can see or enter it.
- **Delivery:** each member gets the link by DM. Anyone whose DMs are closed is mentioned in the lobby channel instead.
- **Games with in-game voice** get a private text channel for gamertags instead of a voice channel, as the brief asks.
- **Cleanup:** a channel nobody joins is deleted after the server's empty-channel timer, a used channel is deleted shortly after the last person leaves, and a text channel goes after a quiet period. This survives bot restarts.
- **Lobby endings:** the host can start early with fewer players or cancel; a lobby nobody fills expires; a host who leaves hands over to the next member.

**Not in M4:** notifying people about a new lobby (M5, with the 6-minute widening), targeting friends, a list of people or a group (M6), clan waves (M7). M4 lobbies are seen by whoever reads the lobby channel.

## 2. Changes from the original plan

| # | Original plan | This plan | Why |
|---|---|---|---|
| 1 | `/lobby` only | **Also a Start a lobby control on the game list panel and the setup panel** | The client asked for it, and most members won't use commands. Both panels exist from M3. |
| 2 | In-game voice games get a text channel **as well as** the voice channel | **A text channel instead of a voice channel** | The brief says "instead of using Discord VC". Decision 2 offers both. |
| 3 | "VC deletes 10 minutes after creation if empty" | **The server's own empty-channel timer** (`/admin config limits`, 10 by default, 20 on our test server) | It's already a setting from M1, and the brief mentions both 10 and 20 minutes |
| 4 | Not mentioned | **Start now** with fewer players, **lobby expiry**, and **host handover** | Flagged in the plan review before M1: without them, half-full lobbies stay open forever |
| 5 | Not mentioned | **Text channels stay alive while people write in them** | In-game voice groups never join a voice channel, so an "empty" timer alone would delete their channel mid-game |
| 6 | "Reject if blocked pairs exist" | **Block with any current member refuses the join; ignore doesn't** | M3's rule: ignore stops notices, block keeps people apart. The refusal never names the reason. |
| 7 | Not mentioned | **One open lobby per person per server** | Stops one person filling places in several lobbies and holding them all |
| 8 | Not mentioned | **Recovery after a crash:** a channel created just before a crash is found and adopted, not duplicated | Creating a channel and recording it can't happen in one step |

## 3. Research findings

### Discord, from its documentation

Read on 2026-11-23.

| Topic | Finding | Effect on the design |
|---|---|---|
| Voice user limit | 0 to 99, where 0 means no limit | Party sizes are already kept between 2 and 99 by M2 |
| Channel names | 1 to 100 characters | Names are "Game N", shortened if needed |
| Channels per category | **50** | The bot fills a lobby category, then moves to the admin's next one (M1 supports several per kind, in order) |
| Channels per server | **500** (error 30013) | `/admin check` already warns at 450. A lobby that can't get a channel tells its members. |
| Creating a channel | Needs Manage Channels. Overwrites set at creation may only grant permissions the bot itself has. | The bot grants only View Channel, Connect and Send Messages, which it has |
| Changing overwrites later | Needs **Manage Roles** | M4 never changes an existing channel's members. "Start now" closes the lobby instead of adding late joiners. |
| Voice states | Arrive with the Guild Voice States intent (on since M1); the server's current voice states come with each server at connect | Who is in each temporary channel is known live, and rebuilt after a restart |
| Messages without Message Content | The event still arrives, with the text empty | A text channel's activity is seen without reading any message |
| DM errors | 50007: the person's DMs are closed. 40003: opening DMs too fast (no published number). | Fallback mention for 50007. At most 99 DMs per lobby, sent one after another. |

### From Milestone 1's live checks

- A channel locked with permission overwrites is invisible to non-members, and its link works from a DM (tested with two accounts).
- Timed deletion survives a forced bot restart.
- People with **Move Members** or **Administrator** can still drag others into a locked channel. That's Discord's design; the setup guide will say so.

### Where the work runs

The bot process sees voice states and messages, and the worker only has Discord's REST API, which can't list who is in a channel. So:

| Work | Runs in | Why |
|---|---|---|
| Joins, leaves, buttons | Bot process | Interactions arrive there |
| Counting who is in each temporary channel | Bot process | Only the gateway reports voice states. The count is written to Postgres. |
| Creating channels, DMs, deleting channels, expiry | Worker, as jobs | REST is enough, and jobs survive restarts |

The deletion job reads the count from Postgres and deletes only an empty channel. Postgres stays the truth and a job stays a wake-up call, as M1 set out.

### Not checked yet

| Question | When it gets answered |
|---|---|
| How fast Discord lets one server create channels in a burst | Part D's tests; it matters for game nights (M8), not single lobbies |
| A real 4-player lobby with 4 accounts | Live check: two accounts cover a full lobby of 2. Four needs two more people; integration tests cover 4 and more. |

## 4. What I need from you

| # | Item | Details | Blocks |
|---|---|---|---|
| 1 | **A lobby channel and category on the test server** | A text channel such as `#lobbies`, set with `/admin config lobby-channel`. The Lobbies category from M1 is already set up. | Part I |
| 2 | **Your second account** | For joining, blocking and full-lobby checks | Part I |
| 3 | **Two more accounts, if you can** | Friends or spare accounts, to see a 4-player lobby fill live. Optional. | Nothing |
| 4 | **The client's answers** | Decisions 2 to 5 in section 12 | Nothing; each is a default |

## 5. How a lobby works

```text
   start ──▶ OPEN ──(last place taken)──▶ FILLED ──▶ channels created, links sent
              │  │
              │  ├──(host presses Start now, 2+ members)──▶ STARTED ──▶ channels created
              │  ├──(host presses Cancel, or everyone leaves)──▶ CANCELLED
              │  └──(expiry time passes)──▶ EXPIRED
              └── host leaves ──▶ the earliest member becomes host
```

**Rules for joining**, checked inside one database transaction with the lobby row locked, so two clicks can't take the last place:

1. The lobby is open and has a free place.
2. The person isn't already in it, and isn't in another open lobby on this server.
3. Nobody in the lobby has a **block** with them, either way. The refusal says only "You can't join this lobby." An ignore doesn't stop a join.

**The size** comes from M2's party-size rule for the chosen mode on this server. The host may set a smaller size (2 or more), never a larger one.

**Expiry:** an open lobby closes after the server's lobby expiry time, 30 minutes by default and changeable in `/admin config limits`.

## 6. The temporary channels

**Creating, when a lobby fills or starts:**

1. Pick the first lobby category, in the admin's order, that still exists, has fewer than 50 channels and where the bot has its permissions. None left: the lobby is marked failed, its post says so, and `/admin check` shows why.
2. Name it after the game and the lowest free number: "Valorant 1", "Valorant 2".
3. Voice channel: user limit = the lobby size. Everyone else can't see or connect; each member can; the bot can manage it.
4. Game with in-game voice: a private text channel instead, with a first message listing the members and inviting them to share gamertags.
5. Record it, then DM each member the link. A failed DM (closed DMs) is collected, and those members are mentioned once in the lobby channel.

**Deleting:**

| Situation | When it's deleted |
|---|---|
| Nobody ever joined the voice channel | After the server's empty-channel timer |
| People joined, then the last one left | 30 seconds after the last leave, so a quick reconnect doesn't lose it |
| Text channel | After the empty-channel timer passes with no message |
| Someone is in it, or wrote recently, when a timer fires | Not deleted; the next leave or quiet period decides |
| An admin deleted it by hand | The bot forgets it |

**After a restart**, the bot rebuilds each temporary channel's head count from Discord's voice states, deletes those that should already be gone, and re-arms the timers of the rest. A minute-by-minute sweep (the empty `system.sweep` from M1) catches anything a lost timer missed.

## 7. Data model

New tables and one new setting, in one migration:

```text
lobby
  id                 serial      PK
  guild_id           snowflake   FK guild_settings, cascade
  host_id            snowflake
  game_id            int         FK game
  mode_id            int         FK game_mode, NULL when the game has one mode
  size               int         2..99, fixed when the lobby opens
  note               text        NULL, up to 100 characters ("chill games, mic needed")
  status             enum        open | filled | started | expired | cancelled | failed
  post_channel_id, post_message_id     snowflake   where the lobby post lives
  created_at, expires_at, closed_at
  UNIQUE: one open lobby per host per server

lobby_member
  lobby_id FK cascade, user_id, joined_at
  PRIMARY KEY (lobby_id, user_id); index (user_id) for "already in an open lobby here"

temp_channel
  channel_id         snowflake   PK
  guild_id           snowflake   FK guild_settings, cascade
  lobby_id           int         FK lobby, NULL for later uses (game nights, hangouts)
  kind               enum        voice | text
  occupants          int         voice only, kept by the bot from voice states
  had_member         boolean
  last_activity_at   timestamptz  text: last message; voice: last leave
  created_at

guild_settings
  + lobby_expiry_min int default 30, 5..240
```

Indexes support the sweep: open lobbies by expiry time, temporary channels by server.

## 8. Work breakdown

### Part A: Schema and the lobby rules (3 h)

1. The migration in section 7.
2. `src/domain/lobbies/`: the state changes in section 5 as pure functions (`canJoin`, `afterLeave`, `canStartNow`), plus database operations that lock the lobby row: `openLobby`, `joinLobby`, `leaveLobby`, `startNow`, `cancelLobby`, `expireLobby`.
3. Joining uses M3's `relationBetween` for blocks and M2's `resolvePartySize` for the size. No rule is written twice.

**Done when:** 20 people clicking Join at once on a 5-place lobby gives exactly 5 members, a blocked person is refused both ways, and a second open lobby is refused.

### Part B: Starting a lobby (3.5 h)

1. `/lobby start game [mode] [size] [note]`, server only. The game suggestions show your own games first, then other games; starting a lobby for a game not on your list adds it, and the reply says so.
2. A game with several modes and no mode chosen gets a private mode dropdown, reusing M2's mode list.
3. **Game list panel:** in a server, a **Start a lobby** dropdown of the games on the current page. In a DM it's left out, with a note that lobbies start in a server.
4. **Setup panel:** a fourth button, **Start a lobby**, opening a private dropdown of your games.
5. Refused up front with a clear reason: no lobby category set up, no place to post, or you already have an open lobby here.
6. Small fix from client feedback: the game list's ◀ ▶ buttons become **◀ Previous** and **Next ▶**.

**Done when:** all three ways post the same lobby, and every refusal names what to do.

### Part C: The lobby post and its buttons (3.5 h)

1. Posted in the lobby channel (`/admin config lobby-channel`), or where the command was used if none is set. It shows the game, mode, size, host, note, members, places left, and when it expires.
2. **Join** and **Leave** for everyone; **Start now** and **Cancel** work only for the host and tell anyone else so privately.
3. Every click re-reads the lobby, as M1's rules require, and the post is redrawn after each change.
4. A member who leaves the server is removed from open lobbies; a host who leaves hands over.
5. `/lobby list` shows the open lobbies on this server with links; `/lobby cancel` cancels your own.

**Done when:** joining, leaving, starting early, cancelling and expiry all update the post correctly from two accounts.

### Part D: Creating the channels (3 h)

1. Category choice, naming, overwrites and the text-channel alternative from section 6.
2. Runs as a job (`lobby.open-channels`) started the moment the lobby fills, with a fixed job ID so it runs once.
3. **Crash safety:** before creating, the job looks for a channel it may already have made for this lobby (same name, same members) and adopts it instead of making a second.
4. Errors: no usable category, the 500-channel limit or missing permissions mark the lobby failed, and its post says what an admin should fix.

**Done when:** a filled lobby gets exactly one channel in the right category, with the right limit, visible only to its members, even when the job is run twice.

### Part E: Delivering the link (1.5 h)

1. DM each member: the game, the channel link and its name.
2. DMs that fail with "closed DMs" are collected; those members are mentioned in one message in the lobby channel.
3. The lobby post itself shows the channel link once filled, as a last fallback.

**Done when:** a member with DMs closed still gets a mention and the link.

### Part F: Channel lifecycle (4 h)

1. **Head count:** the bot updates `occupants` from voice-state changes for temporary channels only, and rebuilds every count at startup.
2. **Timers:** `channel.check` jobs, one per channel and event (created, last leave, quiet text), each deleting only if the channel is still empty or quiet when it runs.
3. **Text keep-alive:** a message in a temporary text channel moves its quiet timer, written at most once a minute per channel.
4. **Hand-deleted channels** are forgotten; a lobby whose channel vanishes is closed.
5. **The sweep** (every minute, from M1) re-arms lost timers, deletes overdue channels and expires overdue lobbies.

**Done when:** an unused channel goes after the timer, a used one about 30 seconds after the last leave, a chatty text channel stays, and all of it holds across a restart.

### Part G: Settings and checks (1 h)

1. `/admin config limits lobby-expiry-minutes` (5 to 240).
2. `/admin check` adds: whether the lobby channel is usable, and the space left in each lobby category (of 50).
3. The setup guide gets the Move Members note.

### Part H: Tests (1.5 h)

The unit and integration tests in section 10, including a 20-person join race and a full lobby of 4 with simulated members.

### Part I: Live checks and acceptance (2 h)

The acceptance list in section 11 with your two accounts, written click by click as in M3.

### Hours

| Part | Hours |
|---|---|
| A: Schema and the lobby rules | 3 |
| B: Starting a lobby | 3.5 |
| C: The lobby post and its buttons | 3.5 |
| D: Creating the channels | 3 |
| E: Delivering the link | 1.5 |
| F: Channel lifecycle | 4 |
| G: Settings and checks | 1 |
| H: Tests | 1.5 |
| I: Live checks and acceptance | 2 |
| **Total** | **23** (original plan: 20) |

The original split was 4 for the command and game picker, 3 for the post and buttons, 5 for filling and the channel, 2 for DMs, 2 for the text channel, 3 for the timer and cleanup, and 1 for categories.

## 9. Commands added

| Command or control | Who | Where |
|---|---|---|
| `/lobby start game [mode] [size] [note]` | Everyone | Servers |
| `/lobby list`, `/lobby cancel` | Everyone | Servers |
| Join, Leave, Start now, Cancel on the lobby post | Everyone (Start now and Cancel: host) | The lobby channel |
| Start a lobby dropdown on the game list | Everyone | Servers |
| Start a lobby button on the setup panel | Everyone | Servers |
| `/admin config limits lobby-expiry-minutes` | Manage Server | Servers |

`db:migrate` and `commands:deploy` need to run once after M4.

## 10. Order of work and testing

**Order**, one commit per step: A, then C (so lobbies work without channels), then B, D, E, F, G, H, and I last, then merge to `main`.

| Level | What's covered |
|---|---|
| Unit | Join rules and their order; state changes; size bounds; channel naming and numbering; overwrites (exactly the members, nobody else); category choice (order, the 50 limit, a missing category); deletion decisions for every row of section 6; post layout within Discord's limits for 2 to 99 members |
| Integration (real Postgres and Redis) | The 20-person join race; one open lobby per person; block refusals both ways; expiry, cancel and host handover; the channel job run twice makes one channel (fake Discord REST); head counts rebuilt after a restart; the sweep catching a lost timer |
| Live | Section 11, from two accounts |

## 11. Deliverables and acceptance

**Deliverables:** the lobby tables and migration; `/lobby` with its three ways to start; the lobby post and buttons; channel creation, delivery and cleanup; the new setting and checks; updated README, setup guide and command lists; `docs/milestones/M4-results.md`.

**Acceptance.** The first four come from the original plan; the plan's 4-player check runs in tests, and live with 2 accounts (or 4, if you can get two more):

| # | Check | How |
|---|---|---|
| 1 | A lobby fills and a voice channel appears in the configured category | Second account joins a 2-place lobby |
| 2 | Only lobby members can see and connect | A third account, or the second account against a lobby it isn't in |
| 3 | The channel goes after the timer if nobody joins | Fill a lobby, don't join, wait the timer (set to 1 minute for the test) |
| 4 | The channel goes after the last person leaves | Join and leave; it's gone about 30 seconds later |
| 5 | Starting from the game list and the setup panel works | Both controls post a lobby |
| 6 | Two clicks can't oversell a lobby | The 20-person race test |
| 7 | A blocked person can't join, and isn't told why | Second account blocks you, then tries to join your lobby |
| 8 | Start now, Cancel and expiry work | Each from the lobby post |
| 9 | Links arrive by DM, with a fallback | Second account with DMs closed is mentioned instead |
| 10 | In-game voice games get a text channel that stays while used | A game marked with in-game voice |
| 11 | Cleanup survives a restart | Stop the bot while a channel is due, start it again |
| 12 | CI passes | Green on GitHub |

## 12. Decisions for your review

| # | Decision | My default | Alternatives |
|---|---|---|---|
| 1 | **23 hours against 20** | Take 3 hours from contingency | Drop `/lobby list` and the setup panel button (about 1 h), and host handover (cancel instead, 0.5 h) |
| 2 | In-game voice games | A text channel **instead of** voice, as the brief says | Both a text and a voice channel (the original plan) |
| 3 | Start now with fewer players | Closes the lobby to new joins | Keeps it open and adds late joiners to the channel; needs Manage Roles on every server |
| 4 | Lobby expiry | 30 minutes, changeable per server | Longer, or no expiry |
| 5 | Starting a lobby for a game not on your list | Allowed; the game is added to your list | Your list only |
| 6 | One open lobby per person per server | Yes | Allow several |
| 7 | Grace after the last person leaves | 30 seconds | Immediate, or up to 2 minutes |
| 8 | Where the post goes with no lobby channel set | The channel where the lobby was started | Refuse until an admin sets one |

## 13. Risks

| Risk | Likelihood | What happens then |
|---|---|---|
| A moderator drags someone into a locked channel | Medium | Discord allows it for Move Members and Administrator; documented for admins |
| A crash between creating a channel and recording it | Low | The retry adopts the channel it finds instead of making a second |
| The 500-channel or 50-per-category limit is hit | Low for lobbies | The next category is used; failing that, the lobby says so and `/admin check` shows why |
| Members with closed DMs miss the link | Medium | Mentioned in the lobby channel, and the post carries the link |
| Lost timers after a Redis or worker failure | Low | The minute-by-minute sweep catches overdue channels and lobbies |
| Discord rate-limits channel creation in a burst | Low for lobbies | Jobs retry with backoff; measured before game nights need it |

## 14. Sources

- [Discord: channel resource](https://docs.discord.com/developers/resources/channel): user limit, name length, 50 channels per category, Edit Channel Permissions needing Manage Roles
- [Discord: guild resource](https://docs.discord.com/developers/resources/guild): Create Guild Channel and its permissions
- [Discord: gateway events](https://docs.discord.com/developers/events/gateway-events) and [gateway intents](https://docs.discord.com/developers/events/gateway): voice states, Guild Create, Message Create without Message Content
- [Discord: JSON error codes](https://docs.discord.com/developers/topics/opcodes-and-status-codes): 50007, 40003, 30013, 10003, 50013
- This project's [Milestone 1 live results](M1-probe-results.md) and the original plan PDFs (M4, and sections 7.1 to 7.3 of the technical guide)
