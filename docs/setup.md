# Setup guide

## 1. Create the Discord application

Use a separate application for testing, so experiments never touch production.

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and choose **New Application**.
2. On **General Information**, copy the **Application ID**. This is `DISCORD_APP_ID`.
3. On the **Bot** tab:
   - Choose **Reset Token** and copy it. This is `DISCORD_TOKEN`. Discord only shows it once.
   - Under **Privileged Gateway Intents**, turn on **Server Members Intent** and **Presence Intent**.
   - Leave **Message Content Intent** off.
4. Save the changes.

Unverified bots can use these intents freely. Applying to Discord only comes up as a bot approaches 100 servers.

## 2. Create a test server

1. In Discord, create a new server.
2. Turn on Developer Mode: **User Settings > Advanced > Developer Mode**.
3. Right-click the server icon and choose **Copy Server ID**. This is `DEV_GUILD_ID`.
4. Create a category for temporary channels, for example "Lobbies".
5. Invite a **second Discord account**. It proves that locked channels block other people.

## 3. Configure the project

```bash
cp .env.example .env
```

Fill in `DISCORD_TOKEN`, `DISCORD_APP_ID` and `DEV_GUILD_ID`. Keep the token out of chat, code and screenshots. `.env` is ignored by git.

## 3b. IGDB keys (optional)

The bot works without them, using only the hand-checked list. With them, it imports thousands of multiplayer games with covers and popularity.

1. Sign in to [Twitch](https://www.twitch.tv) and turn on two-factor authentication (Settings, Security and Privacy).
2. At the [Twitch developer console](https://dev.twitch.tv/console), choose **Register Your Application**: any name, OAuth Redirect URL `http://localhost`, category **Application Integration**, client type **Confidential**.
3. Open the application, copy the **Client ID**, and create a **New Secret**.
4. Put them in `.env` as `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET`.

## 4. Start services and the bot

```bash
docker compose up -d postgres redis
```

```bash
npm run db:migrate
```

Load the hand-checked game list:

```bash
npm run catalog:curated
```

With IGDB keys, import the full catalog (a few minutes the first time):

```bash
npm run catalog:import -- --full
```

```bash
npm run commands:deploy
```

```bash
npm run invite-url
```

Open the printed link and add the bot to your test server. Then:

```bash
npm run dev
```

Leave this terminal open and don't type in it. It only runs the bot. `npm run dev` restarts the bot whenever you press Enter there, and slash commands typed there do nothing.

## 5. Set up the server

Everything from here happens **inside Discord**, in the message box of any text channel in your test server. Type `/`, pick the command from the popup, fill in its options and press Enter. Replies are private messages that only you can see.

1. `/ping` should report the database and Redis as OK.
2. `/admin category add kind:lobby category:Lobbies label:Games`
3. `/admin check` should report no failures.
4. `/game search`, then type `league` and pick League of Legends. The card lists its modes at 5 players.
5. **"Not playing" role:** in Server Settings, Roles, create a role called "Not playing" and drag it below the bot's own role. Then run `/admin config not-playing-role role:Not playing`. Members with it get no notices from this server. Discord's Onboarding or Channels & Roles can let members pick it themselves.
6. **Setup panel:** `/admin panel post channel:#your-channel`, then pin the message. Members press its buttons to set up their games and notifications.

7. **Lobbies:** create a text channel such as `#lobbies`, then `/admin config lobby-channel channel:#lobbies`. Lobby posts go there; without it they go where the lobby was started. Voice channels are made in the `kind:lobby` categories from step 2, in their order. Moderators with Move Members or Administrator can still drag people into a locked lobby channel; that's how Discord works.
8. If you posted the setup panel before Milestone 4, post it again with `/admin panel post` and pin the new one: it now has a **Start a lobby** button. Unpin and delete the old one.

After updating to a new milestone, run `npm run db:migrate` and `npm run commands:deploy` once, then restart the bot.

## 6. Live checks

Use these to check any new server. The Milestone 1 results are in [M1-probe-results.md](milestones/M1-probe-results.md).

**Locked voice channel:** run `/admin check probe-vc:true`.

- You receive the link by DM, and it opens the channel.
- The second account can't see or join the channel.
- The channel disappears after 2 minutes, even if the bot restarts in between.

`/admin check` reports a missing Manage Roles permission as a failure, even though locked channels can be created without it. Later features need it to add people to existing channels, so keep it on.

**Watch Together:** copy a voice channel's ID, then run:

```bash
npm run probe:watch-together -- --channel YOUR_VOICE_CHANNEL_ID
```

Open the printed invite within an hour. The activity starts in that voice channel. The first time, Discord asks you to authorize Watch Together.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Discord refused the requested intents" | Turn on both intents from step 1 |
| "Discord rejected DISCORD_TOKEN" | Reset the token and update `.env` |
| Typing a command in the terminal only restarts the bot | Commands go in Discord's message box, not the terminal |
| `/ping` isn't listed | Run `npm run commands:deploy`, then restart Discord. Global commands can take a little longer to appear. |
| `/admin` isn't listed | Check `DEV_GUILD_ID` and that your account has Manage Server |
| "Invalid environment" on startup | The message names the variable to fix |
| "Invalid environment ... IGDB_CLIENT_ID: missing" from `catalog:import` | Add the IGDB keys from step 3b |
| "Twitch refused the IGDB credentials" | Recheck the Client ID, or create a new secret |
| `/game search` lists nothing | Run `npm run catalog:curated` |
| `/games`, `/notifications` or `/block` isn't listed | Run `npm run commands:deploy`, then restart Discord |
| "Block in lobbies" isn't under right-click, Apps | Same: run `npm run commands:deploy`. The menus deploy to the test server. |
| "This server has no lobby category yet" | `/admin category add kind:lobby category:<a category> label:Games` |
| A lobby says "Couldn't create a channel" | Its message names the cause; `/admin check` shows category space and permissions |
| A lobby channel isn't deleted | Someone may still be in it, or the bot was offline; it goes within a minute of the bot being back |
| `/admin check` says the member list is still loading | Wait a minute after startup; a large server loads in chunks of 1,000 |
| "Your DMs are closed for this server" | In that server's Privacy Settings, allow direct messages, then press Open in DMs again |
| Can't connect to Postgres or Redis | Run `docker compose up -d postgres redis` |

## Production

This guide sets up development. The production server, the release branch and everything around them are covered in [runbook.md](runbook.md). The plan behind them is in [milestones/M7-cloud-release-plan.md](milestones/M7-cloud-release-plan.md).
