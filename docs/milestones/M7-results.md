# Cloud Release: Results

**Status: built and tested locally; go-live waits for the Oracle server.** Everything that can run without the owner's accounts has been built and tested. The live steps (section 3) follow once the Oracle VM exists.

## 1. Automated checks (2026-11-30)

`deploy/test/server-test.sh` creates a fresh Ubuntu 24.04 server in a container. The server has systemd and its own Docker Engine, and the test reaches it over real SSH. It then runs the real scripts against it with the real test bot. Final run: commit `0a3016b`, all 22 checks passed in 553 seconds.

| # | Check | Result |
|---|---|---|
| 1 | Fresh server reachable over SSH as the admin user | Passed |
| 2 | `bootstrap.sh` sets the server up | Passed. Installs packages and Docker, sets log rotation, creates the deploy user, generates a random DB password, sets up the GitHub key (fingerprint checked) and the CI key, hardens SSH, enables ufw and automatic updates, and starts the timers. |
| 3 | A second bootstrap run changes nothing | Passed |
| 4 | SSH: passwords and root login off | Passed (`sshd -T`) |
| 5 | Only port 22 listens on public addresses | Passed (`ss -tln`) |
| 6 | Firewall active, inbound SSH only | Passed |
| 7 | The CI key gets no shell or port forwarding, and malformed requests are refused | Passed |
| 8 | Secrets typed in with `set-secret`; files `root:deploy 640`; random DB password | Passed |
| 9 | First deploy: build, back up, migrate, load the game list (95 games), start, healthy, register commands | Passed. 200 s including the first image build. |
| 10 | The same commit deployed again is harmless | Passed (image reused) |
| 11 | A commit not on `release` is refused | Passed |
| 12 | A broken release rolls back by itself, and the previous version keeps serving | Passed |
| 13 | Reverting the bad merge deploys the fixed state | Passed |
| 14 | Manual rollback: an earlier release commit redeploys | Passed |
| 15 | Health ping, system check and nightly backup run and report to Healthchecks; backups uploaded off-site | Passed (against a local Healthchecks stand-in and a local "off-site" folder) |
| 16 | Backups are encrypted with age | Passed |
| 17 | Restore drill: every table matches | Passed (16 tables) |
| 18 | Restore replaces the live database, and the bot comes back healthy | Passed |
| 19 | A stopped bot is reported as a failure | Passed |
| 20 | Server reboot: Docker and the bot come back by themselves | Passed |
| 21 | Lint: `shellcheck` on every script, `actionlint` on the workflows, Prettier | Clean |
| 22 | CI on GitHub with the reusable workflow | Passed (run on `0a3016b`) |

## 2. Memory, measured

Measured on the test server with the test bot connected:

| Container | Memory |
|---|---|
| Bot and worker | 132 MB |
| Postgres | 48 MB |
| Redis | 7 MB |

The plan had assumed 1.5 GB. The real figure is far lower, so the VM is sized at **2 cores and 2 GB**, with 2 GB of swap for image builds, instead of 4 GB.

With the three 5,500-member communities, the bot is estimated at 300 to 450 MB. Adding the operating system, Docker and Oracle's agent puts the server at roughly 35–50% memory use, above Oracle's 20% idle line. This is checked on Oracle's own chart a week after go-live.

## 3. Live checks (after the VM exists)

| # | Check | Result |
|---|---|---|
| L1 | Bootstrap on the Oracle VM; port 22 only (provider rules plus Oracle's security list) | Pending |
| L2 | Merging `main` into `release` deploys automatically (Release workflow green) | Pending |
| L3 | A failing check stops a release before the server | Pending |
| L4 | Redeploy button | Pending |
| L5 | Backups reach Backblaze B2; restore drill on the VM | Pending |
| L6 | Healthchecks emails on a stopped bot, and clears | Pending |
| L7 | Lobby end to end with the production bot; restart during a lobby | Pending |
| L8 | Bot runs with the owner's PC off; Oracle billing $0 after the first month | Pending |
| L9 | Oracle memory chart at 30–70% after a week | Pending |

## 4. Found and fixed during the build

| Problem | Fix |
|---|---|
| `.gitignore` ignores `.env.*`, so `.env.production.example` would never be committed | The templates are `deploy/app.env.example` and `deploy/ops.env.example` |
| `sshd` uses the first value it reads, so a cloud image's `50-cloud-init.conf` could overrule our settings | Our file is `01-lobby-bot.conf`, which loads first |
| Ubuntu 24.04 starts SSH through socket activation, where `systemctl reload ssh` can fail | `try-reload-or-restart` |
| Cloud images report the timezone as `Etc/UTC` | Accepted as UTC, so a second bootstrap run changes nothing |
| Pushes to `release` would run CI twice (CI and Release) | CI ignores `release`; Release calls the same CI as a reusable workflow |
| Memory far below the plan's estimate | VM sized at 2 GB, not 4 (section 2) |
