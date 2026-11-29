# Milestone 7: Cloud Release (Implementation Plan)

| | |
|---|---|
| **Status** | Plan, waiting for your review. No code yet. |
| **When** | After Milestone 6 (friends and friend groups). Section 13 asks whether it should come straight after Milestone 5 instead. |
| **Branch** | `milestone/m7-cloud-release`, created from `main` and pushed to GitHub |
| **Budget** | 14 hours |
| **Running cost** | **$0 a month** on Oracle Cloud's Always Free tier, with free backups and free monitoring |
| **Result** | The bot runs around the clock in the cloud on the client's servers, deploys with one click, backs itself up nightly, and alerts us when it's down |

## 1. What this milestone delivers

At the end of M7 the bot no longer depends on your PC:

- **A cloud server** on Oracle Cloud's Always Free tier, running the bot, the worker, Postgres and Redis together. It costs nothing to run.
- **A production bot** on the client's own Discord application, separate from our test bot, with its commands registered for every server.
- **One-click deployments** from GitHub. Each deploy backs up the database, applies migrations, restarts the bot, checks it's healthy, and rolls back automatically if it isn't.
- **Nightly backups** to a second, independent provider (Backblaze B2, free up to 10 GB), with a tested restore.
- **Monitoring:** an alert by email and Discord within about 10 minutes if the bot stops, or if a backup is missed.
- **A hardened server:** key-only SSH, a firewall with no open ports apart from SSH, automatic security updates, and secrets readable only by root.
- **A runbook** covering restart, logs, rollback, restoring a backup, rotating the bot token, and rebuilding the server from scratch.
- **A rebuild script** that turns any fresh Ubuntu server into a working bot host in under an hour. This protects us if Oracle reclaims the server or we ever need to move.

**Note on numbering:** this milestone becomes M7. The later milestones move up one number each: clan trees become M8, game nights M9 and M10, and so on, with trials as M15.

## 2. What the bot needs from a host

| Need | Why | Effect on the choice |
|---|---|---|
| **Always on, 24/7** | A Discord bot keeps one long-lived connection to Discord's gateway. It can't sleep, and it can't run as "serverless" functions. | Rules out free tiers that sleep when idle (such as Render's free web services) |
| **About 1.5 GB of memory** | Node with the full member list of three 5,500-member communities (about 30 MB of members, plus presences), Postgres (about 300 MB), Redis (under 100 MB) and the operating system | 1 GB machines are tight; 2 GB or more is comfortable |
| **A few GB of disk** | The database grows slowly (game lists, lobby history kept 30 days) | Any VM is enough |
| **No inbound traffic** | The bot connects out to Discord. Nothing connects in. | No domain, no web certificate, no open ports except SSH |
| **Durable storage** | Postgres holds the truth, and Redis holds job timers | A real disk, not a disposable container |
| **Off-site backups** | A free cloud account can be reclaimed or closed | Backups go to a different provider |

## 3. Choosing the provider

Checked on 2026-11-29. Free tiers change often, so the numbers are re-checked on the day of setup.

| Option | Monthly cost | What you get | Always on? | Verdict |
|---|---|---|---|---|
| **Oracle Cloud Always Free, Ampere A1** | **$0** | 2 ARM cores, **12 GB memory**, 200 GB disk, 10 TB outbound traffic a month, 20 GB object storage | Yes. An idle instance may be reclaimed (see below). | **Chosen.** Eight times the memory we need, at no cost. |
| Google Cloud free tier (e2-micro) | $0 | 2 shared cores (about a quarter of a core sustained), **1 GB memory**, 30 GB disk, **1 GB outbound traffic a month**, US regions only | Yes | **Fallback.** Workable with swap and a tuned Postgres, but tight. |
| AWS free plan | $0 for up to 6 months | Up to $200 in credits for new accounts (since July 2025), then normal prices | Until the credits run out | Not free in the long run |
| Render | About $7 a month or more | The free tier sleeps after 15 minutes without web traffic. A bot needs a paid background worker, and the database and Redis cost extra. | Only when paid | Too expensive for what it gives |
| Railway, Fly.io | Usage-billed | Trial credit only; no lasting free tier for new users | Only when paid | Not free |
| Hetzner Cloud | From €5.49 a month, plus a public IPv4 address | Shared-core VMs in the EU and US (exact specs checked on the day) | Yes | **Paid fallback**, if we ever need to leave the free tiers |

**Why Oracle:** it's the only option that is free indefinitely and gives far more than the bot needs. The bot, Postgres and Redis use about 1.5 GB of the 12 GB.

**Oracle's 2026 change:** this year Oracle halved the free ARM allowance, from 4 cores and 24 GB to the current 2 cores and 12 GB. Its documentation now gives "1,500 OCPU hours and 9,000 GB hours per month", which is exactly 2 cores and 12 GB running all month. That is still far more than we need.

**The two Oracle risks, and how we handle them:**

| Risk | What Oracle says | What we do |
|---|---|---|
| **Idle reclamation** | An Always Free instance "may be reclaimed" if, over 7 days, CPU (95th percentile), network and memory use all stay under 20%. A quiet bot can look idle. | Upgrade the account to **Pay As You Go**. Always Free resources stay free on it, and the community widely reports that reclamation doesn't apply to paid accounts. Oracle's page doesn't say so explicitly, so we also set a **$1 budget alert**, keep **off-site backups**, and keep the **rebuild script**, so a reclaimed server returns within an hour. We do **not** run fake load to look busy. |
| **"Out of host capacity"** | Oracle's note: a temporary shortage of free shapes in the home region | Try the region's other availability domains, retry later, or upgrade to Pay As You Go, which gets priority. The home region is chosen carefully, because Always Free works only there and the choice is permanent. |

## 4. The deployment design

```text
 GitHub (main branch)
   │  "Deploy" button (or a release tag)
   ▼
 GitHub Actions ── runs the full CI first ── then SSH ──▶ Oracle VM (Ubuntu, ARM)
                                                       │
                                                       ├─ deploy.sh: back up DB → build image → migrate
                                                       │            → restart → health check → roll back if unhealthy
                                                       │
                                                       ├─ docker compose (production file)
                                                       │     bot+worker │ postgres 18 │ redis 8 (no ports published)
                                                       │
                                                       ├─ nightly backup timer ──▶ Backblaze B2 (encrypted)
                                                       └─ 5-minute health timer ──▶ Healthchecks.io ──▶ email + Discord alert
```

Choices made in the design, each with the main alternative:

| Decision | Chosen | Why | Alternative |
|---|---|---|---|
| Shape | **One VM with Docker Compose** | Matches development exactly, costs nothing, and is simple to run | Managed database and Redis (they cost money or are too limited when free) |
| Where the image is built | **On the server itself, from the exact commit** | The server is ARM. Building there is native and needs no image registry, and GitHub runner minutes stay minimal. | Build for ARM in GitHub Actions and push to GitHub's container registry (slower emulated builds, and private packages use storage quota) |
| Deploy trigger | **A manual "Deploy" button** in GitHub Actions, running only after CI passes | We decide when the client's servers change, and nothing deploys unchecked | Deploy on every push to `main` |
| Rollback | **Automatic** if the bot isn't healthy within 2 minutes: the previous image is kept and restarted | A bad release never stays up | Manual only |
| Migrations | Forward-only, with a **database backup taken just before each one** | Undoing a migration means restoring that backup | Down-migrations (error-prone) |
| Discord commands | Registered globally by the deploy, **only when their definitions changed** | Discord limits how often commands can be created | Register by hand |
| Secrets | A root-only `/etc/lobby-bot/.env`, never in git or GitHub | Simple and safe | A secrets manager (unnecessary for one server) |
| Backups | `pg_dump` nightly and before each deploy, encrypted, to **Backblaze B2** | A different company from the host, so a closed Oracle account can't take the backups with it. Free up to 10 GB; our dumps are a few MB. | Oracle Object Storage (free, but at the same provider) |
| Monitoring | A **push** check to **Healthchecks.io** every 5 minutes | Nothing has to be opened to the internet | A pull monitor such as UptimeRobot, which would need the health port exposed |
| Process roles | One container running both bot and worker (`PROCESS_ROLE=all`), as today | The simplest option; they can be split later without code changes | Separate containers from day one |

## 5. Security of the server

- **SSH:** keys only. Root login and passwords are off. Logins come from a deploy key used by GitHub Actions and from your own key.
- **Firewall:** both Oracle's network rules and the server's `ufw` allow only SSH. Postgres, Redis and the health port are never published, and are reachable only inside Docker.
- **Updates:** Ubuntu's unattended security upgrades, plus `fail2ban` on SSH.
- **Secrets:** the production bot token, a long random database password and the IGDB keys live in a root-only `.env` (mode 600). The bot runs as a non-root user inside its container (already the case).
- **Least access:** the server's GitHub deploy key can only read the repository.
- **Token rotation:** a runbook step resets the Discord token and restarts the bot in about 2 minutes. Use it when people with access change.

## 6. Work breakdown

### Part A: Accounts and ownership (1 h, mostly guidance for the client)

1. **Oracle Cloud:** the client creates the account, so the client owns it. Sign-up asks for a card to verify identity; Always Free use isn't charged. Choose the home region (section 13), upgrade to Pay As You Go, and set a $1 budget alert to the client's email.
2. **Backblaze B2** for backups, and **Healthchecks.io** for alerts. Both have free plans.
3. **Production Discord application**, owned by the client: create it, turn on the Server Members and Presence intents, invite it to the client's servers with our invite link, and send us the token through a secure channel (not chat).

**Done when:** each account exists and we have access, without anyone sharing passwords.

### Part B: Building the server (3 h)

1. Create an Ampere A1 VM: 2 cores, 12 GB, Ubuntu LTS for ARM, a 100 GB boot disk, and network rules allowing only SSH.
2. `deploy/bootstrap.sh`, a repeatable setup script:
   - creates a deploy user with SSH hardening, `ufw` and `fail2ban`;
   - turns on unattended upgrades, adds 2 GB of swap and sets the timezone to UTC;
   - installs Docker Engine with the Compose plugin, with log rotation set to 10 MB × 5 files per container;
   - creates the folder layout (`/opt/lobby-bot`, `/etc/lobby-bot`, `/var/backups/lobby-bot`).
3. Run it twice to prove it's safe to re-run.

**Done when:** a fresh VM becomes a ready host by running one script, and a port scan shows only SSH open.

### Part C: Production configuration (2 h)

1. `deploy/docker-compose.prod.yml`:
   - no ports published to the host;
   - the database password taken from the server's `.env`;
   - restart policies, health checks on every service, and memory limits (bot 1.5 GB, Postgres 2 GB, Redis 512 MB);
   - named volumes for data, and Redis's existing settings that never evict data.
2. `.env.production.example`, documenting every variable. The production values exist only on the server.
3. Postgres tuned for the VM's memory.

**Done when:** the stack starts on the VM from the production file, survives a reboot, and stores nothing secret in git.

### Part D: The deploy pipeline (3 h)

1. `deploy/deploy.sh <commit>`, run on the server:
   - fetch the commit, and build an image tagged with it, keeping the previous image;
   - back up the database, then apply migrations;
   - restart, and wait up to 2 minutes for the health check;
   - on failure, restart the previous image and report it;
   - register Discord commands globally when their definitions changed.
2. `.github/workflows/deploy.yml`:
   - a manual **Deploy** button, plus release tags;
   - the existing CI job runs first;
   - then it connects to the server over SSH, with the key and host fingerprint stored as GitHub secrets, and runs `deploy.sh`.
3. One deploy at a time, enforced by GitHub's concurrency setting.

**Done when:** pressing Deploy on a good commit updates the bot, and deploying a deliberately broken commit rolls back by itself.

### Part E: Backups and restore (2 h)

1. A nightly backup at 03:30 UTC, run by a systemd timer:
   - compressed `pg_dump`, encrypted, uploaded to B2 with `rclone`;
   - kept for 14 days of dailies and 8 weeks of weeklies;
   - each successful run pings its own Healthchecks check.
2. `deploy/restore.sh <backup>`: restores into a fresh database, then swaps it in.
3. **Restore drill:** restore last night's backup on a scratch database and compare row counts.

**Done when:** a backup appears in B2 every night, and the drill restores it correctly.

### Part F: Monitoring (1 h)

1. Every 5 minutes, a timer checks the bot's `/healthz` endpoint inside Docker and pings Healthchecks.io. If no ping arrives for 10 minutes, Healthchecks emails us and posts to a private Discord channel through a webhook.
2. A daily check of disk and memory, with a warning when the disk passes 80%.
3. `/admin check` in Discord stays the in-app health view.

**Done when:** stopping the bot raises an alert within about 10 minutes, and starting it again clears the alert.

### Part G: Go-live and runbook (2 h)

1. First production deploy and global command registration.
2. Server setup for the client's servers, following the admin manual (categories, lobby channel, setup panel, roles). Done together with the client.
3. Smoke test on a client server: a 2-player lobby fills, the voice channel appears, and it's cleaned up afterwards.
4. `docs/runbook.md` covers:
   - deploy, restart and logs;
   - rollback, and restoring a backup;
   - rotating the token;
   - rebuilding the server elsewhere: on Google Cloud's e2-micro, or on Hetzner.

**Done when:** the bot answers on the client's server from the cloud, with your PC switched off.

### Hours

| Part | Hours |
|---|---|
| A: Accounts and ownership | 1 |
| B: Building the server | 3 |
| C: Production configuration | 2 |
| D: The deploy pipeline | 3 |
| E: Backups and restore | 2 |
| F: Monitoring | 1 |
| G: Go-live and runbook | 2 |
| **Total** | **14** |

The original plan's M13 (Hardening and deploy, 20 hours) included deployment. Moving it here reduces that milestone by about 8 hours, so the net addition to the project is about 6 hours.

## 7. Monthly cost

| Item | Cost |
|---|---|
| Oracle Always Free VM, disk and traffic | $0 |
| Backblaze B2 (backups well under 10 GB) | $0 |
| Healthchecks.io (free plan) | $0 |
| GitHub Actions (a few minutes per deploy) | $0, within the free minutes |
| Domain and web certificate | Not needed |
| **Total** | **$0**. The $1 Oracle budget alert would tell us before anything were ever charged. |

## 8. Commands and files added

| Item | Purpose |
|---|---|
| **Deploy** button (GitHub, Actions tab) | Release a checked commit to production |
| `deploy/bootstrap.sh` | Turn a fresh Ubuntu server into a bot host |
| `deploy/docker-compose.prod.yml` | The production stack |
| `deploy/deploy.sh` | Back up, build, migrate, restart, check, roll back |
| `deploy/backup.sh`, `deploy/restore.sh` | Nightly backups and restores |
| `.env.production.example` | Every production setting, documented |
| `docs/runbook.md` | What to do when something happens |

## 9. Order of work and testing

**Order:** A (accounts, which can take the client a day), then C and D, which can be tested on a local Linux VM before the Oracle server exists, then B, E, F and G.

| Check | How |
|---|---|
| Bootstrap is repeatable | Run it twice on a fresh VM; the second run changes nothing |
| Nothing is exposed | A port scan from outside shows only SSH |
| Survives a reboot | Reboot the VM; the bot comes back by itself and lobbies keep working |
| Deploy works | Deploy a small change; the bot shows it |
| Rollback works | Deploy a commit that fails its health check; the previous version is back within 3 minutes |
| Backups restore | The restore drill matches row counts |
| Alerts fire | Stop the bot; the alert arrives; start it; the alert clears |
| Lobbies work end to end | A 2-player lobby on a client server, from the cloud |
| Restart safety holds in the cloud | Restart the bot during a lobby; channels are reconciled, as in M4 |

## 10. Deliverables and acceptance

**Deliverables:** the cloud server and production bot; the bootstrap, compose, deploy, backup and restore scripts; the Deploy workflow; monitoring; `docs/runbook.md`; an updated setup guide; and `docs/milestones/M7-results.md`.

**Acceptance:**

| # | Check |
|---|---|
| 1 | The production bot runs 24/7 in the cloud, with your PC off |
| 2 | Monthly cost is $0, shown in the Oracle billing page after the first full month |
| 3 | One click deploys a checked commit |
| 4 | A broken release rolls back automatically |
| 5 | A backup lands off-site every night, and a restore was tested |
| 6 | An alert arrives within about 10 minutes of the bot stopping |
| 7 | Only SSH is open, with keys only |
| 8 | The bot recovers by itself from a server reboot |
| 9 | The runbook covers restart, rollback, restore, token rotation and a full rebuild |
| 10 | A lobby works end to end on a client server |

## 11. What we need from the client

| # | Item | Notes |
|---|---|---|
| 1 | **An Oracle Cloud account**, owned by the client | Card verification at sign-up; upgraded to Pay As You Go, with a $1 budget alert; we're added as a user |
| 2 | **A Backblaze B2 account** | Free; we get an access key restricted to one bucket |
| 3 | **A production Discord application** | With both privileged intents on; the token sent securely; invited to their servers |
| 4 | **Which servers, and who sets them up** | For go-live, done together |
| 5 | **The IGDB keys**, if not sent by then | Turns on the nightly catalog refresh in production |

## 12. Risks

| Risk | Likelihood | What happens then |
|---|---|---|
| Oracle has no free capacity in the chosen region | Medium | Try other availability domains, retry later, or upgrade to Pay As You Go first. Last resort: start on the Google Cloud e2-micro fallback. |
| Oracle reclaims or closes the server | Low with Pay As You Go | Rebuild from the bootstrap script and last night's B2 backup, on Oracle, Google Cloud or Hetzner, in about an hour |
| Free tiers change again | Medium over years | The $1 budget alert warns first, and the design is provider-neutral (any Ubuntu VM) |
| A release breaks production | Low | CI must pass first, and an unhealthy release rolls back by itself |
| Disk fills with logs or backups | Low | Log rotation, backup retention, and the 80% disk alert |
| The bot token leaks | Low | Stored only on the server; the runbook rotates it in minutes |
| Discord rate-limits a burst of activity | Low at this size | The bot already backs off and retries. Same as on your PC. |

## 13. Decisions for your review

| # | Decision | My default | Alternatives |
|---|---|---|---|
| 1 | **When this milestone runs** | After M6, as you asked | **Straight after M5**, because the original plan pilots the bot on the client's server after M5, and a pilot needs hosting |
| 2 | Provider | Oracle Always Free, upgraded to Pay As You Go | Google Cloud e2-micro (free but tight), or Hetzner (about €6 a month, simplest) |
| 3 | Home region | The Oracle region closest to the client's members that has free ARM capacity on the day. Discord's gateway is reachable worldwide, so latency isn't critical. | A region the client names |
| 4 | Who owns the accounts | The client, with us added as users | Ours, transferred later (harder) |
| 5 | A staging copy on the same server | No: keep testing locally with the test bot | Run the test bot on the same VM too (free, about 1 GB more memory), so the client can try new features before production |
| 6 | Deploy trigger | A manual Deploy button | Automatic on every merge to `main` |
| 7 | Numbering | This becomes M7, and later milestones move up one | Keep the old numbers and call this "M6b" |

## 14. Sources

- [Oracle Cloud: Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm): the A1 allowance of 1,500 OCPU hours and 9,000 GB hours a month, 200 GB of storage, 10 TB of outbound traffic, the idle reclamation rule, and the capacity note
- Third-party reports of Oracle's 2026 reduction from 4 cores and 24 GB: [cloudpicked.com](https://cloudpicked.com/oracle-cloud-free-tier-guide-en.html), [mrplanb.com](https://www.mrplanb.com/datacenter/free-vps-tiers), [unixgaming.org](https://unixgaming.org/oracle-cloud-free-tier-vs-aws-gcp-game-servers-2026/)
- [Google Cloud: free features](https://docs.cloud.google.com/free/docs/free-cloud-features): e2-micro, regions, disk and egress
- [AWS: Free Tier credits and the 6-month free plan](https://aws.amazon.com/about-aws/whats-new/2025/07/aws-free-tier-credits-month-free-plan)
- [Render: Discord bot hosting](https://render.com/hosting/discord-bots) and [free tier comparison](https://render.com/articles/platforms-with-a-real-free-tier-for-developers-in-2026)
- [Hetzner Cloud](https://www.hetzner.com/cloud/): shared plans from €5.49 a month, excluding VAT
- [Backblaze B2 pricing](https://www.backblaze.com/cloud-storage/pricing): first 10 GB free
- This project's `Dockerfile`, `docker-compose.yml` and CI workflow
