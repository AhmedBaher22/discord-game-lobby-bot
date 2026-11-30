# Cloud Release (Implementation Plan)

| | |
|---|---|
| **Status** | Approved and built; all 22 automated server checks passed. Go-live waits on a server: Option A or B below. |
| **When** | **Now, before Milestone 5 (notifications) and Milestone 6 (friends).** It was first planned as M7, after M6, so the branch and this file keep the M7 name. Section 14 covers numbering. |
| **Branch** | `milestone/m7-cloud-release`, from `main`, pushed to GitHub |
| **Budget** | 16 hours (was 14: automatic release deploys add 2) |
| **Running cost** | **Option A (Oracle, client's account): $0.** **Option B (Google Cloud, your account): about $3.65 a month** for the IPv4 address. Everything else is on free plans. See "Update" below. |
| **Result** | Beta 1 runs in the cloud 24/7. Merging `main` into the `release` branch tests the code and, if every test passes, updates the live bot automatically. If the new version isn't healthy, the previous one comes back by itself. |

Facts were checked on 2026-11-30 against the pages in section 16. Free plans change, so the numbers are checked again on setup day.

## Update (2026-11-30): two hosting options

Oracle refused the owner's own sign-up (a generic fraud-check error after the card was verified). The
owner's decision is to prepare two options in parallel, each with a complete step-by-step guide:

| | Option A: [Oracle, in the client's account](../hosting/oracle-client-account.md) | Option B: [Google Cloud, your account](../hosting/google-cloud.md) |
|---|---|---|
| Who signs up | The client. They then give the developer an admin user limited to one compartment. | You |
| Server | Ampere A1, 2 cores, 2 GB, 2 GB swap, Ashburn | e2-micro, 2 shared vCPUs, 1 GB, 2 GB swap, `us-east1` |
| Monthly cost | $0 (never upgraded) | About $3.65 for the IPv4 address ($0.005/hour, 1 free hour a month), plus local tax. The first 90 days come from the $300 credit. |
| Why the cost | Nothing is paid | Google bills every in-use public IPv4 address. An IPv6-only server would be free, but Discord, GitHub and Backblaze have no IPv6 addresses, so the bot needs IPv4. The VM, the 30 GB standard disk and up to 200 GB of Standard-tier outbound traffic are free. |
| Code | Unchanged | Same code. The containers' memory caps now fit a 1 GB server (Postgres 512 MB, Redis 128 MB, bot 768 MB; measured use about 190 MB together). The image build peaks at about 770 MB, measured in a 1 GB container, and swap absorbs it on the server. The deploy job may take up to 45 minutes. |

AWS was also checked. Since July 2025, new accounts get $100–200 of credit for at most 6 months, then
need a paid plan: about $7 a month on Lightsail (1 GB, IPv4 included) or about $10–11 on EC2. That is
dearer than Google, so AWS isn't one of the options.

Moving the live bot from one to the other is written out in [hosting/switching.md](../hosting/switching.md), with exact commands and a way back.

Everything below describes the Oracle design. The server scripts, release flow, backups and monitoring
are identical for Google; only the VM creation and the cost rules differ, as the two guides explain.

## 1. What this milestone delivers

- **A cloud server** on Oracle Cloud's Always Free tier. It runs the bot, the background worker, Postgres and Redis together, with your PC switched off.
- **A production bot**, a separate Discord application from our test bot, with its commands registered on every server it joins.
- **A release branch with continuous deployment.** Work merges into `main` as today. When `main` is merged into `release`, GitHub Actions:
  1. runs every check: format, lint, types, migrations, 382 tests, and the Docker build;
  2. only if all of them pass, tells the server to deploy that exact commit;
  3. the server backs up the database, builds the new version, applies migrations, registers commands, and restarts;
  4. it waits for the bot to report healthy; if it doesn't within 2 minutes, it puts the previous version back.
- **Manual controls.** A "Redeploy" button deploys any earlier release commit; this is how you roll back on purpose. Reverting a merge on `release` does the same automatically.
- **Nightly backups**, encrypted, to a second company (Backblaze B2, free, no card), with a restore that is actually tested.
- **Monitoring.** An email alert within about 10 minutes if the bot stops or a backup is missed. GitHub also emails you when a deploy fails.
- **A hardened server:** key-only SSH, a firewall that admits only SSH, automatic security updates, and secrets readable only by root.
- **A runbook** for restart, logs, rollback, restoring a backup, rotating the bot token, and rebuilding the server from scratch.

## 2. What the bot needs from a host

| Need | Why | Effect on the choice |
|---|---|---|
| **Always on** | A Discord bot keeps one long-lived connection to Discord's gateway. It can't sleep or run as "serverless" functions. | Rules out free tiers that sleep when idle |
| **Under 1 GB of memory** | Measured on 2026-11-30 (Part C): bot 132 MB, Postgres 48 MB, Redis 7 MB on the test server. With three 5,500-member communities the bot grows to an estimated 300–450 MB; the operating system, Docker and Oracle's agent add about 400 MB. | 2 GB is comfortable; 1 GB works with 2 GB of swap (the Google option) |
| **No inbound traffic** | The bot connects out to Discord. Nothing connects in except our SSH. | No domain, no certificate, no web ports |
| **A real disk** | Postgres holds the truth; Redis holds job timers | A VM with a persistent disk, not a throwaway container |
| **Off-site backups** | A free account can be closed or reclaimed | Backups go to a different company |

## 3. The provider: Oracle Cloud Always Free

| Option | Can it charge your card? | What you get | Verdict |
|---|---|---|---|
| **Oracle Always Free (never upgraded)** | **No.** Without an upgrade the account has no way to bill. During the first 30 days a $300 trial credit covers anything that isn't free, and the card isn't charged. | Up to 2 ARM cores and 12 GB of memory (Ampere A1), 200 GB of disk, 10 TB of outbound traffic a month | **Chosen** |
| Google Cloud e2-micro | **Yes**: the public IPv4 address costs about $3.65 a month. Traffic is free up to 200 GB a month on the Standard tier. A budget alert only warns; it doesn't stop billing. | 1 GB memory, 2 shared vCPUs | **Option B** (see "Update" above) |
| AWS free plan | After 6 months or $200 of credits | Small VMs | Not free in the long run |
| Render, Railway, Fly.io | Paid for an always-on worker | Trial credit, or sleeping free tiers | Not free |
| Hetzner | €5.49 or more a month | A small VM | Paid fallback only |

### Oracle's free limits, and what we use

| Limit (Always Free, home region) | Free amount | We use | Room left |
|---|---|---|---|
| Ampere A1 cores | 1,500 core-hours a month (2 cores all month) | 2 cores × 744 h = 1,488 in a 31-day month | Within the limit |
| Ampere A1 memory | 9,000 GB-hours a month (12 GB all month) | 2 GB × 744 h = 1,488 (see "idle rule" below) | 83% unused |
| Boot and block disk | 200 GB in total | One 50 GB boot disk | 150 GB |
| Outbound traffic | 10 TB a month | Well under 10 GB (estimate: Discord API calls and updates) | Over 99% unused |
| Public IP | One per free VM | One | n/a |
| Object Storage | 20 GB | Not used: backups go to Backblaze | n/a |

### The idle rule: why the server gets 2 GB, not 12

Oracle's page says an Always Free instance **may be reclaimed** if, over 7 days, all three of these stay below 20%:

- CPU use at the 95th percentile;
- network use;
- memory use, which applies to A1 shapes only.

A quiet bot uses little CPU or network, so **memory decides it.** The measured stack plus the operating system comes to roughly 0.7–1 GB. On 12 GB that is 6–8%, which counts as idle; on 4 GB it is about 20%, too close; on 2 GB it is about 35–50%, safely above the line.

So the server is **sized to what the bot really uses**. We don't run fake load. The upgrade-to-Pay-As-You-Go answer used in the first draft of this plan is dropped, because a paid account could charge your card. The steps:

1. **Part C** measures the production stack's real memory use on our machine.
2. The VM is created with 2 cores and 2 GB, plus 2 GB of swap for image builds. The cores make builds fast, and the CPU rule doesn't matter once memory is above 20%.
3. A week after go-live, Oracle's own memory chart is checked against a target of 30–70%. If needed, the VM is resized; that takes a reboot of about 2 minutes.

The off-site backups and the rebuild script stay as the safety net either way.

### Other Oracle facts that shape the plan

- **Home region is permanent**, and Always Free VMs and disks exist only there. Disks created outside it are billed (during the trial, against the credit). Decision 3 picks the region.
- **"Out of host capacity"** means Oracle has no free A1 machines in that region right now. Oracle's advice is to try another availability domain or wait and retry. The free answer is persistence: retry at quiet hours, try each availability domain, or start with 1 core and resize later. Upgrading would fix it, but you ruled upgrading out.
- **Only "Always Free-eligible" resources are created.** The console marks them. During the 30-day trial the console also offers paid shapes; I give you exact click-paths so nothing paid is ever selected. At the end of the trial, anything not free is stopped, which costs nothing.
- **Sign-up card check.** Oracle asks for a card to verify identity. Oracle's FAQ and sign-up pages refused our automated reading, so the hold amount couldn't be confirmed. In the past it has been a small temporary authorization that is released. Prepaid and virtual cards are often refused. You'll see the exact wording on the sign-up page.

## 4. The release flow

```text
 milestone branch ──PR──▶ main ──PR "Release …"──▶ release
   CI on every push        CI                      │ push to release triggers release.yml
                                                    ▼
                         ┌──────────── GitHub Actions (GitHub's machines) ─────────────┐
                         │ job "test": the full CI on that exact commit                 │
                         │ job "deploy" (only if "test" passed):                        │
                         │    ssh deploy@server  <commit>   (a key that can do only    │
                         │                                   this one thing)            │
                         └──────────────────────────────────────┬──────────────────────┘
                                                                ▼
 Oracle VM (Ubuntu 24.04, ARM) ── deploy.sh <commit>
   1. check the commit is on origin/release (nothing else can be deployed)
   2. git fetch with a read-only key; build image lobby-bot:<commit>
   3. back up the database (local copy + Backblaze)
   4. run migrations in a one-off container
   5. register slash commands (bulk overwrite, safe to repeat)
   6. start the new version; wait up to 2 min for /healthz = healthy
   7. healthy → keep it, remember it as "current"; otherwise → restart the previous image
   8. exit code goes back to GitHub: a red run and an email if it failed
```

### Branches

| Branch | What it holds | How it changes |
|---|---|---|
| `milestone/…`, `fix/…` | Work in progress | Pushed freely; CI runs on every push |
| `main` | The next release, always green | Pull requests from work branches |
| `release` | **Exactly what runs in production** | Only by merging `main`, or a hotfix branch, through a pull request |

- **A normal release:** open a pull request from `main` into `release` titled "Release beta 1.1" and merge it. The deploy starts by itself in about 4 minutes and takes 5 to 8.
- **Hotfix:** branch from `release`, open a PR into `release`, merge it (it deploys), then merge `release` back into `main`.
- **Roll back:** revert the bad merge on `release`, which deploys the reverted state; or press **Redeploy** in the Actions tab with an earlier release commit.
- **History:** every successful deploy is tagged (`deploy-<run number>`), so GitHub shows exactly what ran when.

### What GitHub Free allows on a private repository

| Feature | On GitHub Free, private repo | Effect |
|---|---|---|
| Branch protection or rulesets on `release` | **Not available.** GitHub's API told us so for this repo: "Upgrade to GitHub Pro or make this repository public". | Nothing technically stops a direct push to `release`. **The tests still gate every deploy**, because the deploy job runs only after the test job passes on that commit. The "PR only" rule is a convention; Decision 6 covers this. |
| Deployment environments, with approvals and environment secrets | Not available (Pro or Team needed) | The server's key lives in **repository secrets**, which Free does allow. The deploy key can only run the deploy script. |
| Actions minutes | $12 of included usage a month, about 2,000 Linux minutes | CI takes about 3.5 minutes a run. 40 runs a month is about 140 minutes, under 10%. Without a payment method on GitHub, going over **blocks** runs rather than charging. |

### Why GitHub's machines connect to the server, rather than a runner on the server

| | Chosen: GitHub-hosted job connects over SSH | Alternative: self-hosted runner on the server |
|---|---|---|
| Cost | Free (about 1 minute per deploy) | Free |
| Software on the server | None beyond SSH | The runner service, about 150 MB of memory, kept up to date |
| Who can run code on the server | Only the deploy key, locked to `deploy.sh <commit>` | Any workflow that targets the runner. GitHub warns this can be abused by anyone who can push to the repo. |
| ARM support | n/a | GitHub lists Linux ARM64 runners among architectures it marks as preview |
| Needs SSH open to the internet | Yes, key-only and with fail2ban | No |

## 5. Production design

| Decision | Chosen | Why |
|---|---|---|
| Shape | One VM, Docker Compose | The same as development, $0, and simple |
| Image build | On the server, from the exact commit | The server is ARM, so the build is native. No registry is needed, so no storage quota, and GitHub minutes stay low. |
| Processes | One app container in `PROCESS_ROLE=all` (bot and worker), plus Postgres 18 and Redis 8 | As today. They can be split later without code changes. |
| Ports | None published. Postgres, Redis and `/healthz` are reachable only inside Docker. | Nothing to attack except SSH |
| Migrations | Forward-only, run before the new version starts, with a backup taken just before | A rollback to the previous image works because migrations only add things. A destructive change waits a release (expand, then contract). |
| Commands | `deploy-commands --target prod` on every deploy | Bulk overwrite, so an unchanged list doesn't count against Discord's daily creation limit |
| Game catalog | The hand-checked list loads on the first deploy, and again when `data/catalog` changes | The import is already safe to repeat (M2) |
| Secrets | `/etc/lobby-bot/.env`, root-only (mode 600) | Never in git, GitHub or chat. **You type the bot token straight into the server** with a helper that hides the input. |
| Health | The existing `/healthz` (database, Redis, worker, Discord gateway) | Already used by Docker. Deploys and monitoring reuse it. |
| Logs | Docker log rotation: 10 MB × 5 files per container | The disk never fills with logs |
| Restarts | `restart: unless-stopped`, and Docker starts on boot | Survives crashes and reboots. M4's reconciliation tidies lobby channels after a restart. |
| Operating system updates | Unattended security upgrades; when a kernel update needs one, a reboot at 04:30 UTC | About a minute of downtime only when needed; monitoring watches it |

## 6. Security

- **SSH:**
  - key-only;
  - no root login and no passwords;
  - `fail2ban` on;
  - two keys only: your admin key, and the CI deploy key, which is limited by a `command=` rule to `deploy.sh <commit>`, with no shell and no port forwarding.
- **Firewall:** Oracle's network rules and `ufw` both allow only TCP 22 inbound.
- **Server identity:** the server's SSH host key is pinned in a GitHub secret, so GitHub would refuse to deploy to an impostor.
- **Repository access from the server:** a read-only deploy key for this one repository.
- **Secrets:**
  - the bot token, a 32-character random database password, and the B2 key live only in the root-only `.env`;
  - the app runs as a non-root user inside its container (already the case);
  - backups are encrypted with `age`. The private key stays with you, offline in your password manager, so a leaked B2 bucket is unreadable.
- **Token rotation:** a runbook step resets the token in the Developer Portal and restarts the bot in about 2 minutes.

## 7. Backups and restore

| What | When | Where | Kept |
|---|---|---|---|
| `pg_dump` (compressed, encrypted) | Every night at 03:30 UTC | Backblaze B2 bucket, plus a local copy | 30 days in B2; 7 days locally |
| The same | Just before every deploy | B2 and local | Same rules |
| Redis | Not backed up | n/a | Redis holds only timers. Postgres is the truth, and M4's sweep re-creates missing timers. |

- Each backup run pings a Healthchecks check. If a night is missed, you get an email.
- `deploy/restore.sh <file>` restores into a fresh database, checks it, then swaps it in.
- **Restore drill:** before go-live, last night's backup is restored to a scratch database and its row counts are compared with the live one.
- Size: today's database is a few MB. B2's 10 GB free tier holds years of these.

## 8. Monitoring

| Check | How | Alert |
|---|---|---|
| Bot healthy | Every 5 minutes, a timer on the server reads `/healthz` inside Docker and, if healthy, pings Healthchecks.io | Email after 10 minutes without a ping. A Discord webhook too, if Healthchecks offers it on the free plan (checked at sign-up). |
| Backup ran | The nightly backup pings its own check | Email if it is more than 2 hours late |
| Disk and memory | A daily script; pings a third check with a failure if disk is over 80% | Email |
| Deploy failed | GitHub Actions | GitHub emails you about a failed run |
| In Discord | `/admin check` and `/ping` | As today |

Healthchecks.io's free plan has 20 checks; we use 3. No card is mentioned for the free plan.

## 9. Work breakdown

### Part A: Accounts (about 1.5 h, mostly your steps; section 12 lists them)

1. **Oracle Cloud account.** You create it, choose the home region (decision 3), and verify the card. **Never press Upgrade.** Optionally, set a $1 budget alert as a tripwire.
2. **Production Discord application** (decision 4). Turn on the Server Members and Presence intents, and invite it to the test server first.
3. **Backblaze B2:**
   - create the account (no card);
   - create a private bucket;
   - create an application key that can use only that bucket.
4. **Healthchecks.io:** create the account and three checks.

**Done when:** each account exists, and no password or token has been sent in chat.

### Part B: The server (3 h)

1. You create the VM following my click-path:
   - the Always Free-eligible `VM.Standard.A1.Flex` shape, with 2 cores and 2 GB;
   - Canonical Ubuntu 24.04 for ARM;
   - a 50 GB boot disk;
   - a public IP;
   - the SSH public key I generate.

   If you see "Out of host capacity", follow the retry steps.
2. `deploy/bootstrap.sh`, run by me over SSH. It is safe to run again.
   - Creates the `deploy` user, hardens SSH, and sets up `ufw` and `fail2ban`.
   - Turns on unattended upgrades, adds 2 GB of swap, and sets the clock to UTC.
   - Installs Docker Engine and the Compose plugin from Docker's repository, with log rotation.
   - Creates the folders: `/opt/lobby-bot`, `/etc/lobby-bot`, `/var/backups/lobby-bot`.
   - Checks that the Oracle Cloud Agent is reporting memory, which the idle rule uses.
3. Oracle network rules: SSH only.

**Done when:** a second bootstrap run changes nothing, and a port scan from outside shows only port 22.

### Part C: Production configuration (2 h)

1. `deploy/docker-compose.prod.yml`:
   - no published ports;
   - the database password from `.env`;
   - health checks on every service;
   - memory ceilings: app 1.5 GB, Postgres 1 GB, Redis 256 MB (limits, not reservations);
   - named volumes;
   - Redis with no eviction and append-only persistence, as in development.
2. `deploy/.env.production.example`, documenting every variable; the real values exist only on the server.
3. `deploy/set-secret.sh NAME`, so you can type a secret straight into the server's `.env` without it appearing on screen or in shell history.
4. **Memory measurement:** run the production stack in the test server with the test bot, and record it. **Done 2026-11-30:** bot 132 MB, Postgres 48 MB, Redis 7 MB, which moved the VM from 4 GB to 2 GB.
5. Postgres settings tuned for a 2 GB machine.

**Done when:** the production stack runs locally from these files with nothing secret in git, and the memory figure is recorded.

### Part D: The release pipeline (4 h)

1. `ci.yml` becomes reusable (`workflow_call`), so release runs exactly the same checks. It is unchanged for everyday pushes.
2. `.github/workflows/release.yml`:
   - on push to `release`: job `test` (the reusable CI), then job `deploy` (`needs: test`);
   - `deploy` connects with the deploy key and pinned host key from repository secrets, sends the commit, and streams the server's output into the GitHub log;
   - `concurrency: production`, so only one deploy runs at a time and none is cancelled midway;
   - on success, it tags the commit `deploy-<run number>`;
   - a **Redeploy** button (`workflow_dispatch` with a commit input) for manual rollback.
3. `deploy/deploy.sh <commit>`: the eight steps in section 4. It is safe against a second deploy starting at the same time (a lock file), and it logs every step.
4. Tests for the pipeline:
   - a good commit deploys;
   - a commit whose `/healthz` stays unhealthy rolls back by itself;
   - a commit not on `release` is refused;
   - deploying the same commit twice is harmless.

**Done when:** merging a small change into `release` updates the live bot with no manual step, and a deliberately broken release is rolled back with the old version still serving.

### Part E: Backups and restore (2 h)

1. `deploy/backup.sh`: dump, encrypt with `age`, upload with `rclone`, apply retention, and ping Healthchecks. A systemd timer runs it nightly.
2. `deploy/restore.sh`, plus the restore drill.

**Done when:** a backup is in B2, and the drill restores it with matching row counts.

### Part F: Monitoring (1 h)

1. Timers for the health ping (every 5 minutes) and the daily disk and memory check.
2. Alert test: stop the bot and receive the alert; start it again and the alert clears.

### Part G: Go-live and runbook (2.5 h)

1. Create the `release` branch from `main` and open the first release PR: **beta 1**.
2. Merge it. The first automatic deploy loads the catalog and registers commands.
3. Smoke test on the test server with the production bot:
   - `/ping` and `/admin check`;
   - set up a lobby category, the lobby channel and the panel;
   - a 2-player lobby fills, the channel appears, and it is cleaned up afterwards;
   - restart the server during a lobby; channels are reconciled.
4. Leave the test bot on your PC for development; production runs in the cloud. They are separate applications, so they never clash.
5. `docs/runbook.md`, plus `docs/setup.md` and the README updated, and `docs/milestones/M7-results.md`.
6. Inviting the production bot to the client's servers, done together with the client using the admin manual. This can happen any time after the smoke test.

**Done when:** the bot answers 24/7 from the cloud with your PC off.

### Hours

| Part | Hours |
|---|---|
| A: Accounts | 1.5 |
| B: The server | 3 |
| C: Production configuration | 2 |
| D: The release pipeline | 4 |
| E: Backups and restore | 2 |
| F: Monitoring | 1 |
| G: Go-live and runbook | 2.5 |
| **Total** | **16** |

The original plan's M13 included deployment. Moving it here takes about 8 hours off M13, so the net addition is about 8 hours.

## 10. Files added or changed

| File | Purpose |
|---|---|
| `.github/workflows/ci.yml` | Also callable by the release workflow |
| `.github/workflows/release.yml` | Test, then deploy, on every push to `release`; the Redeploy button |
| `deploy/bootstrap.sh` | Turns a fresh Ubuntu ARM or x86 server into a bot host |
| `deploy/docker-compose.prod.yml` | The production stack |
| `deploy/.env.production.example` | Every production setting, documented |
| `deploy/deploy.sh` | Check, back up, build, migrate, register commands, restart, health-check, roll back |
| `deploy/ssh-deploy-command.sh` | The only thing the CI key may run: validates the commit, calls `deploy.sh` |
| `deploy/backup.sh`, `deploy/restore.sh` | Backups and restores |
| `deploy/set-secret.sh` | Type a secret into the server without it showing |
| `deploy/systemd/*` | Backup, health-ping and disk-check timers |
| `docs/runbook.md` | What to do when something happens |

## 11. Testing and acceptance

| # | Check | How |
|---|---|---|
| 1 | The bot runs 24/7 in the cloud | It answers with your PC off, and stays up through a server reboot |
| 2 | **Cost is $0** | Oracle billing shows $0 after the first month. The account was never upgraded, B2 and Healthchecks are on free plans, and GitHub Actions used under its included amount. |
| 3 | Merging into `release` deploys automatically | A small visible change goes live with no manual step |
| 4 | Tests gate the deploy | A release commit with a failing test never reaches the server |
| 5 | A broken release rolls back by itself | A deliberately unhealthy release; the old version keeps serving |
| 6 | Manual rollback works | Redeploy an earlier release commit |
| 7 | Backups land off-site nightly, and a restore was tested | Restore drill row counts match |
| 8 | Alerts fire | Stop the bot: email within about 10 minutes; start it: the alert clears |
| 9 | Only SSH is open, key-only; the CI key can only deploy | Port scan; try a shell with the CI key and it is refused |
| 10 | Idle rule satisfied | After a week, Oracle's memory chart shows 30–70% |
| 11 | Lobbies work end to end from the cloud | 2-player lobby, channel, cleanup, restart reconciliation |
| 12 | Runbook complete | Restart, logs, rollback, restore, token rotation, full rebuild |

## 12. What I need you to do

I do everything that can be done from here: scripts, the server over SSH, GitHub secrets and keys, the branch, the workflows, tests and documentation.

Some steps are yours alone: they need your identity, your card, or a secret only you should hold. When we reach each one I'll give you click-by-click steps. In summary:

| # | Your step | When | Time |
|---|---|---|---|
| 1 | **Create the Oracle Cloud account:** home region (decision 3), card verification, email confirmation. Don't press Upgrade. | Part A | 15–30 min, plus Oracle's approval, which can take up to a day |
| 2 | **Create the VM** with my click-path (shape, image, disk, my SSH key) and send me its public IP. Retry if capacity is short. | Part B | 10 min a try |
| 3 | **Create the production Discord application**, turn on two intents, and type its token into the server with `set-secret.sh` (I give you the one command). | Part A/C | 10 min |
| 4 | **Backblaze B2:** account, bucket and bucket-only key; type the key into the server the same way. | Part A/E | 10 min |
| 5 | **Healthchecks.io:** account and three checks; send me their three ping URLs (these are not secrets of your accounts). | Part F | 10 min |
| 6 | **Keep the backup decryption key** that I generate on your PC in your password manager, then delete the file. | Part E | 2 min |
| 7 | **GitHub billing check:** confirm whether a payment method is on your GitHub account. If yes, I'll show you how to set the Actions budget to $0, so going over is blocked instead of billed. | Part D | 2 min |
| 8 | **Review and merge the first release PR** (beta 1). | Part G | 5 min |
| 9 | **Smoke test** with me in Discord, as in earlier milestones. | Part G | 20 min |

## 13. Risks

| Risk | Likelihood | Handling |
|---|---|---|
| No free A1 capacity in the home region | Medium | Retry at different hours and in each availability domain; start with 1 core and resize later. If it fails for days, decide together (decision 7). |
| Oracle reclaims the VM as idle | Low with the 2 GB sizing | Memory chart checked after a week; resize if needed. Rebuild from the bootstrap script and last night's backup in about an hour. |
| Oracle closes the account | Low | Backups are at Backblaze, and the rebuild script runs on any Ubuntu server |
| A release breaks production | Low | Tests first, health-gated deploy, automatic rollback, and a backup before every migration |
| A migration can't be undone by a rollback | Low | Expand/contract rule for migrations; restore the pre-deploy backup as a last resort (runbook) |
| Someone pushes straight to `release` | Low (only you have access) | Tests still gate the deploy. GitHub Pro ($4 a month) would allow enforcement, but that breaks the $0 rule; not recommended. |
| The CI key leaks | Low | It can only deploy commits already on `release`. Rotate it with the runbook. |
| The SSH port is probed from the internet | Certain, harmless | Keys only, fail2ban, no passwords |
| The bot token leaks | Low | Only on the server; the runbook rotates it in minutes |
| A free plan changes its terms | Medium over years | The design runs on any Ubuntu VM. The runbook includes a move to another provider. |

## 14. Decisions for your review

| # | Decision | My default | Alternatives |
|---|---|---|---|
| 1 | **Numbering** | Keep M5 (notifications) and M6 (friends) as the client knows them. Call this the **Cloud release**, done between M4 and M5. The files keep the M7 name. Later milestones keep the numbers from the earlier renumbering. | Renumber: this becomes M5, and everything after moves up one |
| 2 | **Provider** | **Decided:** two options prepared in parallel. A, Oracle Always Free in the client's account; B, Google Cloud e2-micro in yours (about $3.65 a month). | Hetzner at about €6 a month (paid, simplest) |
| 3 | **Home region** (permanent) | The region nearest to where most of the client's members play. Tell me their country or continent. | One you name |
| 4 | **Who owns the production Discord application** | You, now; transfer it to the client's Discord team later in the Developer Portal | The client creates it now and adds you to their team |
| 5 | **A staging copy of the bot on the same VM** | No. Test locally as today. | Yes: the test bot also runs in the cloud from `main` (about 1 GB more memory, still free) |
| 6 | **How `release` is protected** | Tests gate every deploy, plus a "PR only" convention | GitHub Pro to enforce it ($4 a month, so not $0); or make the repo public (not advised, it's the client's code) |
| 7 | **If Oracle has no capacity for days** | Keep retrying; the bot runs from your PC until then | Option B, Google Cloud; the scripts work there unchanged |
| 8 | **Releases' names** | Beta 1 is the first release; tags `deploy-<run>` | Version numbers (`v0.5.0-beta.1`) in `package.json` and tags |

## 15. Order of work

1. You review this plan and answer the decisions. Then you create the Oracle account (it can take a day) and the Discord app, while I build Parts C and D on our machine.
2. VM created (you), then bootstrap (me), then backups and monitoring (me, with your account steps 4–6).
3. The release branch, the first automatic deploy, and the live checks with you.

## 16. Sources (opened 2026-11-30)

- [Oracle Cloud: Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm). Covers:
  - the A1 allowance (1,500 core-hours and 9,000 GB-hours a month);
  - 200 GB of disk, 10 TB of outbound traffic and 20 GB of Object Storage;
  - the home-region rule and the idle-reclamation rule (CPU, network, and memory for A1);
  - "Out of host capacity", and that Oracle doesn't charge for Always Free resources.
- Oracle's free tier FAQ and sign-up pages refused automated reading (HTTP 403). The card-check details above are therefore unconfirmed and will be read on the page itself at sign-up.
- [Google Cloud free features](https://docs.cloud.google.com/free/docs/free-cloud-features): one e2-micro a month in `us-west1`, `us-central1` or `us-east1`; 30 GB-months of standard persistent disk.
- [Google Cloud network pricing](https://cloud.google.com/vpc/network-pricing#ipaddress): in-use IPv4 on a standard VM is $0.005 an hour; the free tier is 1 hour a month; IPv6 on VMs is free.
- [Google Cloud: 200 GB free Standard Tier traffic](https://cloud.google.com/blog/products/networking/standard-tier-network-now-includes-200-gb-data-transfer-per-month), every month in each region.
- [Google Cloud free trial](https://docs.cloud.google.com/free): 90 days and $300; resources stop at the end unless the account is upgraded; the free tier continues after upgrading.
- [AWS Free Tier changes (July 2025)](https://aws.amazon.com/about-aws/whats-new/2025/07/aws-free-tier-credits-month-free-plan/) and [Lightsail pricing](https://aws.amazon.com/lightsail/pricing).
- DNS checked 2026-11-30: `gateway.discord.gg`, `discord.com`, `github.com` and `api.backblazeb2.com` have no IPv6 (AAAA) addresses.
- [GitHub: managing environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments): environments for private repositories need Pro or Team.
- GitHub's API response for this repository's branch protection: "Upgrade to GitHub Pro or make this repository public to enable this feature."
- [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions): $12 included on Free, and usage is blocked when it runs out without a payment method. Self-hosted runners don't use it.
- [GitHub: secure use](https://docs.github.com/en/actions/reference/security/secure-use) and the [self-hosted runner reference](https://docs.github.com/en/actions/reference/runners/self-hosted-runners): the risks of self-hosted runners, and ARM64 listed as preview.
- [Backblaze B2 pricing](https://www.backblaze.com/cloud-storage/pricing) (first 10 GB free) and the [sign-up page](https://www.backblaze.com/sign-up/cloud-storage) ("No credit card required").
- [Healthchecks.io pricing](https://healthchecks.io/pricing/) (the free plan monitors 20 jobs) and its [FAQ](https://healthchecks.io/faq/).
- This project's `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml`, `src/health.ts` and `src/scripts/deploy-commands.ts`.
