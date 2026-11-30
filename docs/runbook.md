# Production runbook

How the live bot runs, and what to do when something happens. The design is in
[milestones/M7-cloud-release-plan.md](milestones/M7-cloud-release-plan.md).

## At a glance

| What | Where |
|---|---|
| Server | Ubuntu 24.04 with 2 GB swap, on one of two hosts: [Oracle Always Free](hosting/oracle-client-account.md) in the client's account (Ampere A1, 2 cores, 2 GB, Ashburn) or [Google Cloud](hosting/google-cloud.md) (e2-micro, 1 GB, `us-east1`) |
| Admin login | `ssh -i ~/.ssh/lobby_bot_admin ubuntu@<server IP>` |
| Bot, worker, Postgres, Redis | Docker Compose project `lobby` (containers `lobby-app-1`, `lobby-postgres-1`, `lobby-redis-1`) |
| Releases | `/opt/lobby-bot/releases/<commit>`, with `/opt/lobby-bot/current` pointing at the live one |
| Settings and secrets | `/etc/lobby-bot/app.env` (bot), `/etc/lobby-bot/ops.env` (deploys, backups, monitoring) |
| Deploy logs | `/opt/lobby-bot/logs/` on the server, and each run in GitHub's Actions tab |
| Backups | `/var/backups/lobby-bot/` (7 days) and the Backblaze B2 bucket (30 days), encrypted with age |
| Monitoring | Healthchecks.io: health every 5 min, nightly backup, daily disk and memory check |
| Cost | Oracle: $0, as long as the account is never upgraded (don't press **Upgrade**). Google: about $3.65 a month for the IPv4 address; everything else stays in the free tier. |

Commands below that start with `sudo` run on the server after the admin login.

## Releasing

### A normal release

1. Merge the work into `main` (pull request, CI green).
2. On GitHub: **Pull requests**, **New pull request**, base `release` and compare `main`.
3. Title it, for example "Release beta 1.1", then **Create pull request** and **Merge pull request**.
4. Watch **Actions**, **Release**. "Checks" runs everything CI runs on that exact commit, then "Deploy to production" runs.
5. Green means it's live, and the commit is tagged `deploy-<run>-<attempt>`. Red means the old version is still serving; GitHub emails you and the log says why.

The deploy takes about 5 to 8 minutes in total. The bot is offline for about 20 to 40 seconds while it restarts.

### A hotfix

Branch from `release`, fix, open a pull request into `release`, and merge it (it deploys). Then open a pull request from `release` into `main` so `main` has the fix too.

### Rolling back

- **Automatic:** if a new version isn't healthy within 2 minutes, the server puts the previous one back by itself. The run is marked red.
- **By revert:** on GitHub, open the merged release pull request and press **Revert**, then merge the revert pull request. It deploys like any release.
- **Redeploy an earlier release:** **Actions**, **Release**, **Run workflow**. Paste the full 40-character commit of an earlier release (from the `deploy-…` tags, or `sudo cat /opt/lobby-bot/state/history`), then **Run workflow**. It runs the checks on that commit, then deploys it. The server refuses commits that are not on `release`.

**Migrations and rollbacks.** Rolling back changes the code, not the database. Migrations must only add things (new tables, new nullable columns), so the previous version still works. Drop or rename something only in a later release, once nothing uses it. If a release ever has to be undone together with its data, restore the backup taken just before that deploy (see "Restoring").

### Rules for the `release` branch

GitHub Free can't lock a branch on a private repository, so these are conventions:

- Change `release` only through pull requests from `main` or a hotfix branch.
- Never force-push it, and never delete it.

Whatever happens, nothing reaches the server without passing every check first.

## Everyday operations

| Task | Command |
|---|---|
| Is it up, and which commit? | `sudo -u deploy /opt/lobby-bot/bin/ssh-deploy-command status` |
| Live logs | `sudo docker logs -f --tail 100 lobby-app-1` |
| Logs since a time | `sudo docker logs --since 2h lobby-app-1` |
| Restart the bot | `sudo docker restart lobby-app-1` |
| Restart everything | `sudo docker restart lobby-postgres-1 lobby-redis-1 lobby-app-1` |
| Health details | `sudo docker exec lobby-app-1 wget -qO- http://127.0.0.1:8080/healthz` |
| Memory and CPU | `sudo docker stats --no-stream` and `free -m` |
| Disk | `df -h /` |
| Database shell | `sudo docker exec -it lobby-postgres-1 psql -U lobby -d lobby` |
| Timers | `systemctl list-timers 'lobby-*'` |
| Deploy history | `sudo cat /opt/lobby-bot/state/history` |
| Deploy from the server itself | `sudo -u deploy /opt/lobby-bot/bin/ssh-deploy-command deploy <commit>` |

In Discord, `/ping` and `/admin check` work as always.

## Settings and secrets

All settings live in two files on the server:

- `/etc/lobby-bot/app.env`: the bot's settings (token, app ID, database password, IGDB keys).
- `/etc/lobby-bot/ops.env`: settings for deploys, backups and monitoring.

The templates are `deploy/app.env.example` and `deploy/ops.env.example`.

Set or change one value without it appearing on screen:

```bash
sudo /opt/lobby-bot/bin/set-secret app DISCORD_TOKEN
```

The name after `app` or `ops` is the setting to change. Pasting an empty value clears it.

Then restart the bot (`sudo docker restart lobby-app-1`) for `app.env` changes. For `ops.env` changes nothing needs restarting; the next run picks them up.

### Rotating the bot token

Do this if the token may have leaked, or when people with access change.

1. **Discord Developer Portal**, the production application, **Bot**, **Reset Token**, and copy the new token.
2. `sudo /opt/lobby-bot/bin/set-secret app DISCORD_TOKEN`, then paste it.
3. `sudo docker restart lobby-app-1`, and check `status` shows healthy.

### Rotating the CI deploy key

1. On your PC: `ssh-keygen -t ed25519 -N "" -f ~/.ssh/lobby_bot_ci_deploy -C lobby-bot-ci`.
2. Copy the public key to the server and run the bootstrap again with it:

   ```bash
   sudo bash /opt/lobby-bot/current/deploy/bootstrap.sh --ci-key-file <file>.pub
   ```

   This replaces the old key.
3. Update the GitHub secret: `gh secret set DEPLOY_SSH_KEY < ~/.ssh/lobby_bot_ci_deploy`.
4. Then delete the private key from your PC.

## Backups

- **Nightly** at 03:30 UTC, and **before every deploy**.
- Each one is a compressed `pg_dump`, encrypted with **age** to the public key in `AGE_RECIPIENT`.
- Copies are kept on the server for 7 days, and in Backblaze B2 for 30 days (folders `nightly/` and `pre-deploy/`).
- Redis is not backed up. It only holds timers, and they are rebuilt from Postgres.

The private key that decrypts backups is **not on the server**. It's in the owner's password manager, and starts with `AGE-SECRET-KEY-1`.

- Make a backup now: `sudo -u deploy /opt/lobby-bot/current/deploy/backup.sh manual`.
- List them: `sudo ls -lh /var/backups/lobby-bot/`.

### Restoring

**Test a backup (a drill; changes nothing):**

```bash
sudo -u deploy /opt/lobby-bot/current/deploy/restore.sh drill /var/backups/lobby-bot/<file>.dump.age -
```

Paste the private key when asked; the input is hidden. The drill restores into a scratch database and compares every table's row count with the live one. Run it once a quarter.

**Replace the live database with a backup:**

```bash
sudo -u deploy /opt/lobby-bot/current/deploy/restore.sh replace /var/backups/lobby-bot/<file>.dump.age -
```

This stops the bot and restores into a new database. It then swaps the restored copy in, keeping the old one as `lobby_before_<time>`, and starts the bot again. If the bot was already stopped, it stays stopped; start it with `sudo docker start lobby-app-1`.

**A backup that is only in B2:** download the newest one, optionally from one folder (`nightly`, `pre-deploy`, `switch` or `manual`). The last line printed is the local path to pass to `restore.sh`:

```bash
sudo -u deploy /opt/lobby-bot/current/deploy/fetch-backup.sh nightly
```

**Row counts of every table**, to compare two servers: `sudo /opt/lobby-bot/current/deploy/db-counts.sh`.

## Monitoring and alerts

| Healthchecks.io check | Pinged by | Alert means |
|---|---|---|
| `lobby-bot health` (every 5 min, 10 min grace) | `lobby-healthping.timer` | The bot is down or unhealthy, or the whole server is down. Check `status` and the logs, then restart. |
| `lobby-bot backup` (daily, 2 h grace) | `lobby-backup.timer` | Last night's backup failed or didn't upload. Run `backup.sh manual` and read its output. |
| `lobby-bot system` (daily, 2 h grace) | `lobby-syscheck.timer` | Disk is over 80% or memory is low. Check `df -h`, `docker system df` and `docker stats`. |

Each failure email from Healthchecks includes the message the server sent.

## The server

### Oracle's idle rule (Oracle only)

Oracle may reclaim an Always Free VM if, for 7 days, its CPU (95th percentile), network **and** memory use all stay below 20%. The VM has 2 GB so the bot's real memory use (measured at under 1 GB including the system) stays well above that.

Check it once a month:

1. Oracle console, **Compute**, **Instances**, the instance.
2. **Metrics**, **Memory Utilization**, last 7 days.
3. It should sit at 30–70%.

If it ever sits under 25%, the instance is bigger than the load: check `free -m` and `docker stats`, then consider a smaller shape (**Edit**, **Shape**, 1 core with less memory), which takes a reboot. Never run fake load to look busy.

### Updates

- Ubuntu installs security updates every day. If one needs a reboot, the server reboots at 04:30 UTC; the bot is back about a minute later.
- Docker images (`postgres:18-alpine`, `redis:8-alpine`, `node:24-alpine`) refresh on each deploy.
- To re-apply the server setup after changing `deploy/bootstrap.sh`, run it from the live release:

  ```bash
  sudo bash /opt/lobby-bot/current/deploy/bootstrap.sh
  ```

  It is safe to run again.

### Rebuilding the server, or moving to another provider

Moving between the two prepared hosts (Oracle and Google Cloud) is written out command by command, with a way back, in [hosting/switching.md](hosting/switching.md). The outline below applies to any provider.

Nothing in the setup is specific to Oracle except the steps to create the VM. Any Ubuntu 22.04 or 24.04 server works: ARM or x86, Oracle, AWS EC2, Google Compute Engine, Hetzner, a home server. About an hour:

1. **Create the VM.**
   - Ubuntu 24.04, at least 1 GB of memory (the bootstrap adds 2 GB of swap), 30 GB or more of disk, and a public IPv4 address. The network's MTU should be 1500; the bootstrap warns if it isn't.
   - Step-by-step guides for the two prepared hosts: [Oracle](hosting/oracle-client-account.md) and [Google Cloud](hosting/google-cloud.md).
   - Inbound firewall: TCP 22 only. On AWS that's a security group; on Google Cloud a VPC firewall rule; on Oracle a security list.
   - Your admin public key `~/.ssh/lobby_bot_admin.pub`.
   - The admin user is `ubuntu` on Oracle and AWS. On Google Cloud it's the username in the key comment.
2. **Bootstrap it.** From the repo on your PC:

   ```bash
   scp -i ~/.ssh/lobby_bot_admin -r deploy ubuntu@NEW_IP:/tmp/lobby-deploy
   scp -i ~/.ssh/lobby_bot_admin ~/.ssh/lobby_bot_ci_deploy.pub ubuntu@NEW_IP:/tmp/lobby-deploy/ci.pub
   ssh -i ~/.ssh/lobby_bot_admin ubuntu@NEW_IP sudo bash /tmp/lobby-deploy/bootstrap.sh --ci-key-file /tmp/lobby-deploy/ci.pub
   ```

   If the CI private key was deleted, make a new pair first (see "Rotating the CI deploy key").
3. **Let the server read the repository.**
   - Add the public key printed at the end as a deploy key: GitHub repo, **Settings**, **Deploy keys**, **Add deploy key**, with "Allow write access" off.
   - Or run `gh repo deploy-key add <file> --title "lobby-bot server <name>"`.
   - Remove the old server's key.
4. **Copy the settings.**
   - Copy `/etc/lobby-bot/app.env` and `ops.env` from the old server if it is reachable.
   - Otherwise set each value with `set-secret`: the same Discord token and app ID, B2 keys, Healthchecks URLs and `AGE_RECIPIENT`.
   - Keep the database password from the old `app.env` if you will restore its backup. Any password works, because the restore loads data, not users.
5. **Point GitHub at the new server.**

   ```bash
   gh secret set DEPLOY_HOST --body NEW_IP
   ssh-keyscan -t ed25519 NEW_IP | gh secret set DEPLOY_KNOWN_HOSTS
   ```

6. **Stop the old bot**, if it still runs, so two copies never answer at once: `sudo docker stop lobby-app-1`.
7. **Deploy.** **Actions**, **Release**, **Run workflow**, with the commit from `state/current` on the old server, or the newest `deploy-…` tag.
8. **Restore the data.**
   - Copy the newest backup over: `scp` from the old server, or `rclone` from B2.
   - Run `restore.sh replace <file> -`.
9. **Check.**
   - `status` shows healthy, `/ping` answers in Discord, and a lobby works.
   - Then delete the old VM, once you are sure.

The bot keeps its Discord identity because the token and app ID are the same, so servers, members and commands carry over.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Release run fails at "Check the deploy secrets" | The GitHub secrets aren't set | Set `DEPLOY_HOST`, `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS` |
| Fails at "Deploy" with "Host key verification failed" | The server was rebuilt, or its IP changed | Update `DEPLOY_KNOWN_HOSTS` (and `DEPLOY_HOST`); see step 5 above |
| "Refused: … is not on the release branch" | Redeploy given a commit from another branch | Use a commit from `release` |
| "DISCORD_TOKEN is empty" | First setup not finished | `set-secret app DISCORD_TOKEN` |
| "rolled back: … running again" | The new version wasn't healthy | Read the log lines printed above it in the run. Fix, then release again. |
| Unhealthy with `discord: false` in `/healthz` | Bad or reset token, or the intents are off in the Developer Portal | Check the token and the two privileged intents |
| Oracle: "Out of host capacity" when creating the VM | No free ARM capacity right now | Try another availability domain, try again in a few hours, or use 1 core and 2 GB |
| An email saying the instance is idle | The idle rule | See "Oracle's idle rule" above |
| Google: "ZONE_RESOURCE_POOL_EXHAUSTED" when creating the VM | No e2-micro capacity in that zone right now | Try the other zones of the region, or another free region ([guide](hosting/google-cloud.md#3-create-the-server-cloud-shell)) |
| Google: the server stopped by itself around day 90 | The free trial ended without an upgrade | **Billing**, **Upgrade**, then start the VM ([guide](hosting/google-cloud.md#8-before-day-90-keep-the-server-running-after-the-trial)) |
| Google: a budget email at 90% or 100% | Something besides the IP address is being billed | **Billing**, **Reports**, group by SKU, and delete what shouldn't be there |
| Bootstrap warns "network MTU is 1460" | Google's default network | Recreate the VM on a network with MTU 1500 (the guide's commands do this) |
