# Milestone 3: Player Preferences, Game Lists, Ignore and Block (Implementation Plan)

| | |
|---|---|
| **Status** | Implemented on the branch; live checks with you next. Results go in [M3-results.md](M3-results.md). |
| **Branch** | `milestone/m3-player-preferences`, created from `main` and pushed to GitHub |
| **Budget** | 24 hours planned against 20 in the original plan. Section 12 has the options. |
| **Result** | Every player has a game list and notification settings, and every later feature has one shared answer to "may this person be notified or matched?" |
| **Next milestone** | M4: lobbies and temporary voice channels |

## 1. What this milestone delivers

At the end of M3, a player can set themselves up once, in the bot's DMs or in any server, and the bot knows whom to notify. Nothing is sent yet: lobbies arrive in M4 and notifications in M5. M3 builds the data and the rules they use.

- **A personal game list**, managed in DMs or in a server: search, add, remove and page through your games. The list is yours across every server the bot is in.
- **Notification settings:** who may notify you when you're online, what happens when you're idle, whether being in a game stops notifications, how notices reach you, a pause button, and servers you've muted.
- **Ignore and block:** private, two-way exclusions that every later feature checks through one service. The other person is never told.
- **The "not playing" role:** members with the server's role are skipped on that server.
- **Presence detection:** the bot sees what you're playing. It can tell when you're already in a game, and it can add games you play to your list if you turn that on.
- **Privacy commands:** export all your data as a file, or delete it.
- **One eligibility check**, a pure function with table-driven tests, that M5's notifications, M6's friend targeting and M9's game-night sorting all call.
- **A setup panel admins can post** in a channel, so members of a 5,500-person community can set up with one click instead of finding a command.

**Not in M3:** sending notifications (M5), friends and friend groups (M6), and Steam import (M12). M3 stores the "friends only" settings now; they take effect when friends exist in M6.

## 2. Changes from the original plan

| # | Original plan | This plan | Why |
|---|---|---|---|
| 1 | One `notify_pref` value: online_all, friends_only or off | **Separate settings for when you're online, when you're idle, and while you're playing**, plus delivery method, pause and per-server mute | The brief has different rules for online, idle and in-game. One value can't hold them, and the risks section asks for a manual "I'm busy" toggle. |
| 2 | `/ignore` and `/block` with "symmetry rules", undefined | **Both work in both directions. Ignore stops notifications and matching; block also stops sharing lobbies, parties and groups.** Section 5 has the full table. | The plan never said how they differ. Without a difference, one of them is redundant. |
| 3 | Presence auto-detect adds games silently | **Off by default. You turn on "add games I play", or press "Add" when the bot sees you playing something.** | The guide says presence is used transiently. Silently building a list from what someone plays is a privacy surprise. |
| 4 | Not mentioned | **The bot loads each server's full member list at startup** | Discord only sends online members of large servers at connect, and presence updates carry no roles. Without the full list, the bot can't check the "not playing" role or tell which servers a player shares with it. |
| 5 | Not mentioned | **Server-only games appear in DM search for members of that server** | Decision 6 from M2. WoW Ascension players need to add it to their list from DMs. |
| 6 | Not mentioned | **An admin-posted setup panel with buttons** | Most members of large servers never discover slash commands. One pinned message gets them set up. |
| 7 | `/privacy delete` "within 30 days" | **Deletion happens at once, after a confirmation** | Nothing needs a delay; the data is small. |
| 8 | Not mentioned | **A per-user list of servers they don't want notices from** | The role needs an admin to set it up and the bot to manage roles. A personal mute always works. |

## 3. Research findings

### Discord, from its documentation

Read on 2026-11-12. One figure comes from Discord's change log rather than the main reference page; it's marked.

| Topic | Finding | Effect on the design |
|---|---|---|
| Presence updates | Need the Presence intent, which M1 already turned on. Fields: user (may be partial), server, status, activities, client status. **No roles.** | Roles come from the member cache, not presence |
| Status values | `online`, `idle`, `dnd` and `offline`. Invisible users appear as `offline`. | Invisible people are treated as offline and never notified |
| Large servers at connect | Above the large-server threshold (250 at most), Discord sends only online members' presences, and not every member | The bot asks for the full member list once per server at startup |
| Asking for all members | One request per server, answered in chunks of up to 1,000. Needs the Server Members intent (already on). **Limited to one request per server every 30 seconds** (change log, 2025-08-14); going over returns a "rate limited" event with a wait time. | Requests go one server at a time, once at startup and once when the bot joins a server. Later changes arrive as member events. |
| Activity types | 0 Playing, 1 Streaming, 2 Listening, 3 Watching, 4 Custom, 5 Competing. Activities carry the game's name and sometimes Discord's application ID for it. | Playing, Streaming and Competing count as "in a game". Names are matched to the catalog. |
| Custom statuses | Can be hidden from bots by the user's privacy settings (change log, 2026-09-17) | Not used |
| Select menus | 25 options at most. A classic message holds 5 rows of components. | The game list pages at 25 games |
| Modals | 5 top-level components, each a label or text. Labels can hold a text box or a fixed dropdown. | "Add game" opens a search box; the matches come back as a dropdown to pick from |
| User context menus | An app can have 5 user commands. They appear under right-click, then Apps. | "Block" and "Ignore" from right-click on any member |
| Ephemeral messages | Work in DMs too, but disappear when Discord restarts | In DMs the panel is a normal message, so it stays. In servers it's ephemeral, so nobody else sees your list. |

### discord.js 14.28

| Check | Result |
|---|---|
| Member and presence caches | Unlimited by default. M1 only limits the message cache. |
| Memory for the full member list | Roughly 1 to 2 KB per member, so 16,500 members is about 30 MB. Fine on the planned hosting. |
| Modal dropdowns | `LabelBuilder` supports text boxes and dropdowns inside modals |

### Matching what people play to the catalog

Discord shows a game by the name its detection list uses, such as "VALORANT", "Counter-Strike 2" or "Overwatch® 2". M2's name normaliser already turns these into catalog names (case, accents and symbols removed). Names that match no game are counted in a small table with **no user IDs**, so the most common misses can be added as aliases to the hand-checked list.

### Not checked yet

| Question | When it gets answered |
|---|---|
| Whether the user option in `/block` accepts a pasted user ID in a DM | Live check in Part D. If not, blocking happens in servers, and the list is managed anywhere. |
| How many presence updates per second a 5,500-person server produces | M5's load test, using M3's counters |
| Which detected game names miss the catalog | After a week on the client's servers, from the unmatched-names table |

## 4. What I need from you

| # | Item | Details | Blocks |
|---|---|---|---|
| 1 | **A "Not playing" role on the test server** | Server Settings, Roles, create "Not playing" below the bot's role. Then `/admin config not-playing-role`. | Part E live check |
| 2 | **Your second account** | Used for blocking, ignoring and the setup panel | Part I |
| 3 | **Ignore versus block** | Confirm section 5's difference with the client | Nothing; it's a rule in one place |
| 4 | **"Playing" means busy?** | Section 6: the League of Legends client shows "Playing" even in the menu. The default treats that as busy, with a setting to allow lobbies for the same game. Ask the client which default they want. | Nothing; it's a default |

## 5. Ignore and block

Both are private, global (they apply on every server), and work **in both directions**: whoever set them, neither person reaches the other. The other person is never told.

| Effect | Ignore | Block |
|---|---|---|
| Their lobbies never notify you, and yours never notify them | Yes | Yes |
| Never sorted into the same game-night channel or matched together | Yes | Yes |
| Their targeted lobby, wave or group invite skips you | Yes | Yes |
| You can still both join the same lobby yourselves | Yes | **No.** The second one to join gets "You can't join this lobby", with no reason given. |
| Can invite each other to friend lists, groups and parties (M6, M10) | Yes | **No**, with a generic refusal |
| The other person can see it | No | No |

Why two: ignore is for "I don't want their pings", block is for "keep us apart". If someone ignores a friend, they can still play together when they choose to.

**Limits:** 1,000 entries per person. You can't ignore or block yourself or the bot. Setting one replaces the other (ignore becomes block, or back).

**The shared service** answers, quickly and in bulk:

- `relationBetween(a, b)`: none, ignore or block, in either direction
- `excludedAmong(userId, candidateIds)`: everyone in a list who has a relation with this person, in one query
- `relationGraph(userIds)`: every pair inside a group, for M9's game-night sorting

Every later feature uses these, never the table directly.

## 6. Who may be notified: the eligibility check

One pure function, `checkEligibility(candidate, request)`, decides whether one person may get one notice. M5 calls it for every candidate and M6 adds the friend lists. It returns yes or no plus a reason, used in tests and logs only. Reasons are never shown to users, so a block can't be guessed.

**In order, the first "no" wins:**

| # | Rule | Default | Source |
|---|---|---|---|
| 1 | The candidate is the host, or already in the lobby | Skip | Plan |
| 2 | Ignore or block between them and the host, either direction | Skip | Brief |
| 3 | The game isn't on their list | Skip. Never notify about games people didn't choose. | Guide |
| 4 | They have this server's "not playing" role, or muted this server | Skip | Brief |
| 5 | They paused notifications and the pause hasn't ended | Skip | Guide, risk 2 |
| 6 | Their status is offline (including invisible) or Do Not Disturb | Skip | Guide |
| 7 | They're playing, streaming or competing in something | Skip, unless they chose "still tell me about lobbies for the game I'm playing" and it's the same game | Brief |
| 8 | **Idle:** what they chose for idle | Friends' lobbies only | Brief |
| 9 | **Online:** what they chose for online | Everyone | Brief |
| 10 | The lobby targets specific people or a group, and they aren't in it | Skip | M5, M6 |

"Friends only" in rules 8 and 9 has no friends to match until M6, so until then an idle person gets nothing, which is the brief's rule.

**Presence is read, never stored.** The function receives the current status and activities from the bot's live cache. Nothing about who played what, or when, is written to the database.

**Where it runs:** presence and roles live in the bot process's memory, so M5 will work out the audience in the bot process and hand only the sending to the worker. M3 reads presence through one small interface, so M5 can change that if needed.

## 7. Data model

New tables, added by one migration:

```text
user_profile
  user_id            snowflake   PK
  online_scope       enum        everyone | friends | nobody          default everyone
  idle_scope         enum        everyone | friends | nobody          default friends
  while_playing      enum        never | same_game                    default never
  delivery           enum        server_default | dm | channel        default server_default
  auto_add_played    boolean     default false
  paused_until       timestamptz NULL
  dm_failed_at       timestamptz NULL   (M5 sets it when DMs bounce, so it can switch method)
  created_at, updated_at

user_game
  user_id            snowflake
  game_id            int         FK game, cascade (a removed server game leaves every list)
  source             enum        manual | presence | steam
  added_at           timestamptz
  PRIMARY KEY (user_id, game_id); index (game_id, user_id) for "who plays this game"

user_relation
  user_id            snowflake   the person who set it
  target_id          snowflake
  kind               enum        ignore | block
  created_at
  PRIMARY KEY (user_id, target_id); index (target_id, user_id) for the other direction
  CHECK user_id <> target_id

user_guild_mute
  user_id, guild_id FK guild_settings cascade, created_at
  PRIMARY KEY (user_id, guild_id)

unmatched_activity_name
  search_name        text        PK   (normalised game name; no user IDs anywhere)
  display_name       text
  seen_count         int;  first_seen_at, last_seen_at
```

A profile is created the first time someone uses any M3 feature, with the defaults above. Game lists are capped at 200 games per person.

## 8. Work breakdown

### Part A: Schema and profile service (2 h)

1. The migration for section 7, with checks and both-direction indexes.
2. Domain module `src/domain/players/`, with no Discord imports, as in M1 and M2: `getProfile` (creates on first use), `updateProfile` (validated by zod), and the limits.

**Done when:** the migration applies to an empty database and to M2's database, re-runs cleanly, and a removed server game disappears from every list.

### Part B: Game list (5.5 h)

1. Domain: `addGames`, `removeGames`, `listGames` (paged, by name), `hasGame`, and `playersOf(gameId, userIds)` for M5. Adding is safe to repeat. The 200-game cap gives a clear message.
2. **Search across your servers:** in a DM, search shows shared games plus the own games of every server you share with the bot. M2's `searchGames` takes a list of servers instead of one.
3. Commands, all global, so they work in DMs:

| Command | Purpose |
|---|---|
| `/games list` | Opens your game list panel |
| `/games add game` | Adds one game, with autocomplete. The fastest path. |
| `/games remove game` | Removes one game; autocomplete offers only your games |

4. **The panel:** your games, 25 per page, with page buttons. A dropdown removes several at once. "Add games" opens a search box, then shows up to 25 matches in a dropdown that adds several at once. A "Settings" button jumps to section C's panel. In a DM, the panel is a normal message that stays. In a server it's private to you, with an "Open in DMs" button.
5. Every button and dropdown re-reads the list from the database and checks it belongs to the person clicking, as M1's rules require.

**Done when:** you can add, page through and remove games in a DM and in a server, a server's own game shows in DM search only for its members, and the panel stays within Discord's limits with 200 games.

### Part C: Notification settings (2.5 h)

1. `/notifications`, global, opens a settings panel with dropdowns for: when online (everyone, friends, nobody), when idle (everyone, friends, nobody), while playing (never, same game), delivery (server default, DM, channel mention), and "add games I play".
2. Pause buttons: 1 hour, 3 hours, 8 hours, 24 hours, and resume. The panel shows when a pause ends, in Discord's local-time format, so no timezone setting is needed.
3. Server mutes: in a server, "Mute this server" and "Unmute". In a DM, a dropdown of muted servers to unmute.
4. A one-line summary at the top in plain words, such as "Online: everyone · Idle: friends only · Paused until 9:30 PM".

**Done when:** every setting saves and shows correctly after a restart, and the eligibility tests read them.

### Part D: Ignore and block (3.5 h)

1. Domain: the service in section 5, with the 1,000-entry limit.
2. Commands:

| Command | Where | Purpose |
|---|---|---|
| `/block add user`, `/ignore add user` | Servers (DMs if Discord allows, section 3) | Add an entry |
| `/block remove user`, `/ignore remove user` | Anywhere | Remove one |
| `/block list`, `/ignore list` | Anywhere | Your entries, with a dropdown to remove several |
| Right-click a member, Apps, "Block" or "Ignore" | Servers | The quickest way |

3. Every reply is private. Names are looked up when shown, so only Discord IDs are stored.

**Done when:** blocking from the second account is invisible to the first, entries show both ways in the service tests, and the list works in a DM.

### Part E: Member cache, the "not playing" role and eligibility (3 h)

1. **Member cache warm-up:** at startup and when the bot joins a server, request the full member list one server at a time, respecting Discord's limit. `/admin check` reports how many members are loaded.
2. **Presence reader:** one function returns a person's current status and the games they're playing, from the live cache.
3. **The "not playing" role**, set in M1's `/admin config not-playing-role`, read from the member cache.
4. **`checkEligibility`** from section 6, plus `eligibleAmong(request, candidates)`, which loads lists, relations, mutes and profiles in four queries for any number of candidates.

**Done when:** every row of section 6 has a test, both block directions are covered, a member with the role is skipped, and checking 5,000 candidates takes under 100 ms.

### Part F: Presence detection (2.5 h)

1. Match a Playing activity's name to the catalog: exact name or alias, then the most popular match. Results are cached in memory, so presence updates rarely touch the database.
2. **Add games I play** (off by default): when someone who turned it on starts playing a catalog game not on their list, add it with source "presence". Each person and game is checked once a day at most.
3. **"You're playing X right now. Add it?"** at the top of the game list panel, for whoever has it off. It uses only the current presence.
4. Unmatched names are counted, without user IDs, and `npm run presence:unmatched` lists the most common ones for adding as aliases.
5. A server sends one presence update per shared server per change, so updates are de-duplicated per person.

**Done when:** starting a catalog game in Discord adds it (setting on) or shows the button (setting off), a game Discord names differently from the catalog is counted as unmatched, and nothing about play history is stored.

### Part G: Privacy commands (2 h)

1. `/privacy export`: a private reply with a JSON file holding your profile, games, the ignores and blocks **you** set, and your muted servers. It never includes who blocked you.
2. `/privacy delete`: a confirmation button, then everything above is deleted at once, along with the bot's cached data about you. Blocks other people set against you stay, because they protect those people. The reply says so.
3. A privacy section in the README: what's stored, why, and how to remove it.

**Done when:** an export from the second account holds exactly its own data, and after a delete nothing with that user's ID remains except other people's blocks.

### Part H: Setup panel for admins (1 h)

`/admin panel post channel`: posts a message with "My games", "Notification settings" and "Pause on this server" buttons. Each opens that member's own private panel. The message works forever, and admins can pin it.

**Done when:** the second account sets up entirely from the posted panel.

### Part I: Live checks and acceptance (2 h)

The acceptance list in section 11, on the test server, from both accounts and in DMs.

### Hours

| Part | Hours |
|---|---|
| A: Schema and profile service | 2 |
| B: Game list | 5.5 |
| C: Notification settings | 2.5 |
| D: Ignore and block | 3.5 |
| E: Member cache, role and eligibility | 3 |
| F: Presence detection | 2.5 |
| G: Privacy commands | 2 |
| H: Setup panel for admins | 1 |
| I: Live checks and acceptance | 2 |
| **Total** | **24** (original plan: 20) |

The original plan's split was 6 for the DM flow, 3 for settings, 4 for ignore and block, 2 for the role, 3 for presence and 2 for privacy.

## 9. Commands added

| Command | Who | Where |
|---|---|---|
| `/games list`, `/games add`, `/games remove` | Everyone | Servers and DMs |
| `/notifications` | Everyone | Servers and DMs |
| `/block add`, `/block remove`, `/block list` | Everyone | Servers and DMs |
| `/ignore add`, `/ignore remove`, `/ignore list` | Everyone | Servers and DMs |
| Right-click, Apps, "Block" and "Ignore" | Everyone | Servers |
| `/privacy export`, `/privacy delete` | Everyone | Servers and DMs |
| `/admin panel post` | Manage Server | Servers |
| `npm run presence:unmatched` | You | Terminal |

`commands:deploy` needs to run once after M3.

## 10. Order of work and testing

**Order**, one commit per step:

1. Part A: schema and profiles
2. Part D: ignore and block, because everything else checks it
3. Part E: member cache and eligibility, as pure code with tests
4. Part B: game list and panel
5. Part C: settings panel
6. Part F: presence detection
7. Part G: privacy
8. Part H: admin panel
9. Part I: live checks, then merge to `main`

**Tests:**

| Level | What's covered |
|---|---|
| Unit | Every eligibility rule and their order; activity types; name matching; panel layouts within Discord limits at 0, 1, 25, 26 and 200 games; custom ID handling; settings validation |
| Integration (real Postgres and Redis) | Migration; lists and limits; relations in both directions, in bulk; cascade when a server game is removed; export contents; delete leaves nothing; DM search across shared servers; 5,000-candidate eligibility timing |
| Live | Every acceptance check below, from two accounts, in a server and in DMs |

## 11. Deliverables and acceptance

**Deliverables:**

- The player tables and migration
- The game list: commands, panel, and search across shared servers
- The notification settings panel, pause and server mutes
- The ignore and block service, commands and right-click actions
- Member cache warm-up, the presence reader, the "not playing" role and `checkEligibility`
- Presence detection and the unmatched-names report
- `/privacy export` and `/privacy delete`
- `/admin panel post`
- Updated README (with a privacy section), setup guide and command lists
- `docs/milestones/M3-results.md` with the live results

**Acceptance.** The first three come from the original plan:

| # | Check | How |
|---|---|---|
| 1 | A player adds games in DMs | `/games add` and the panel's search in a DM |
| 2 | Blocked pairs are excluded | Unit tests in both directions, for ignore and block |
| 3 | A member with the "not playing" role is skipped | Test, plus the live member cache with the role given to the second account |
| 4 | Lists page and remove correctly | More than 25 games, then remove several at once |
| 5 | Settings are saved and used | Change each, restart the bot, see them kept; tests show eligibility follows them |
| 6 | Pause works | Pause for 1 hour, see it in the panel, resume |
| 7 | Blocking is invisible to the other person | Right-click block from the second account; the first account sees nothing |
| 8 | A server's own game is found from DMs by members only | WoW Ascension from your DM, absent for an account not on that server |
| 9 | Presence detection works | Start a catalog game: added with the setting on, offered with it off |
| 10 | Export and delete work | The second account exports, deletes, and exports again to find nothing |
| 11 | The setup panel works | The second account sets up from the posted panel only |
| 12 | Eligibility is fast | 5,000 candidates under 100 ms in the timing test |
| 13 | CI passes | Green on GitHub |

## 12. Decisions for your review

| # | Decision | My default | Alternatives |
|---|---|---|---|
| 1 | **24 hours against 20** | Take 4 hours from contingency | Drop the admin panel (1 h), the unmatched-names report (0.5 h) and server games in DM search (0.5 h), and simplify the panel to commands plus a remove dropdown (2 h): back to 20 |
| 2 | Ignore versus block | Section 5: ignore stops notices and matching, block also keeps you apart | Make them the same (then drop one command) |
| 3 | Someone shown as "Playing" | Busy for every game, with a per-person setting to allow lobbies for the same game | Not busy for the same game by default (LoL players sitting in the client get lobbies, but so do people mid-match) |
| 4 | Adding games from presence | Off by default, with an "Add" button | On by default (lists fill faster, but it's a privacy surprise) |
| 5 | Others' blocks after you delete your data | Kept, because they protect the people who set them | Deleted too |
| 6 | One list for every server | Yes. Per-server control is the mute and the role. | A separate list per server (more setup for people in all three communities) |
| 7 | Subscribing per game or per mode | Per game; M4 asks for the mode when making a lobby | Per mode (finer, but 3 to 5 times more setup) |
| 8 | Limits | 200 games and 1,000 ignores or blocks per person | Higher or lower |
| 9 | Loading every member | Yes, about 30 MB for 16,500 members | Fetch members on demand (slower checks, more Discord requests) |

## 13. Risks

| Risk | Likelihood | What happens then |
|---|---|---|
| Discord names some games differently from the catalog | High | Unmatched names are counted and become aliases. Manual adding always works. |
| Games that don't report presence | Medium | Those players show as not playing. The pause button covers it, as the guide's risk 2 suggests. |
| A 5,500-person server floods presence updates | Medium | Updates are de-duplicated and the name lookup is cached. M5's load test measures it. |
| Member loading at startup hits Discord's limit | Low | One server at a time, retried after Discord's wait time. Checks before loading finishes treat unknown roles as "not playing", so nobody is wrongly notified. |
| `/block` can't pick a user in DMs | Medium | Blocking happens in servers, by command or right-click. Lists and removal work anywhere. |
| A large member list uses more memory than expected | Low | Measured live and in `/admin check`. Discord.js can drop presences of members the bot doesn't need. |

## 14. Sources

- [Discord: gateway events](https://docs.discord.com/developers/events/gateway-events): Presence Update, Guild Create, Request Guild Members, Rate Limited, activity types and statuses
- [Discord: change log](https://docs.discord.com/developers/change-log): "Introducing Rate Limit When Requesting All Guild Members" (2025-08-14) and the custom status privacy change (2026-09-17)
- [Discord developer newsletter, October 2025](https://discord.com/developer-newsletter/october-2025)
- [Discord: rate limits](https://docs.discord.com/developers/topics/rate-limits)
- [Discord: component reference](https://docs.discord.com/developers/components/reference): select menus, labels and modal limits
- [discord.js: LabelBuilder](https://discord.js.org/docs/packages/discord.js/14.26.0/LabelBuilder:Class) and the [modals guide](https://discordjs.guide/guide/interactions/modals)
- The original plan PDFs: M3 in the project plan, and sections 4, 8 and 15 of the technical guide
