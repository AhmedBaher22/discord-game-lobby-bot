# Switching the live bot between Oracle and Google Cloud

Use this to move the running bot from one host to the other: Oracle → Google or Google → Oracle. The
steps are the same in both directions. Only creating the new server (step 1) and deleting the old one
(step 11) depend on the provider.

There is **no branch per provider**. The same code and setup scripts run on both. GitHub deploys to whichever server two
repository secrets name: `DEPLOY_HOST` (its IP) and `DEPLOY_KNOWN_HOSTS` (its identity). Switching is:

1. prepare the new server;
2. copy its settings over;
3. stop the old bot;
4. point those two secrets at the new server;
5. deploy;
6. restore the data.

| | |
|---|---|
| Time | About 1 hour. Most of it is preparation while the old bot keeps serving. |
| Downtime | About 15–30 minutes: from stopping the old bot (step 5) to the restore (step 8). The first build on a Google e2-micro is the slow part. |
| What moves | The settings (`/etc/lobby-bot/app.env` and `ops.env`) and the database |
| What stays the same | The Discord application, its token and its commands; Backblaze B2; Healthchecks; GitHub's `DEPLOY_SSH_KEY`; the backup key |
| Data loss | None. The bot is stopped before the final backup, so nothing changes after it. |

**OLD** means the server running the bot now, and **NEW** the one you're moving to.

## Before you start

- [ ] The NEW server exists and you can log in to it:
  - Oracle: [Oracle guide](oracle-client-account.md), sections 1–4;
  - Google: [Google guide](google-cloud.md), sections 1–3.
- [ ] You have the **backup key** (`AGE-SECRET-KEY-1…`) from your password manager. Step 8 needs it.
- [ ] `C:\Users\LENOVO\.ssh\lobby_bot_admin` and `lobby_bot_ci_deploy.pub` are on your PC. The CI *private* key isn't needed.
- [ ] `gh auth status` says you're logged in to GitHub.
- [ ] You've told the client's members about a maintenance window of about 30 minutes.

Run everything below in **one PowerShell window**, in order. If you close the window, run step 0 again.

## Step 0: set the two addresses (PowerShell)

```powershell
cd "F:\Discord Game Lobby Bot"
$KEY = "$HOME\.ssh\lobby_bot_admin"
$OLD = "<old server IP>"
$NEW = "<new server IP>"
git fetch origin
```

Check both logins work. Each should print the server's name:

```powershell
ssh -i $KEY "ubuntu@$OLD" hostname
```

```powershell
ssh -i $KEY "ubuntu@$NEW" hostname
```

Type `yes` the first time each one asks about the fingerprint.

## Step 1: set up the NEW server (no downtime)

This sends the setup files from the live release (`origin/release`) and runs the bootstrap. The tar file
is written by git directly, so nothing passes through PowerShell's text pipeline.

```powershell
git archive --format=tar -o "$env:TEMP\lobby-deploy.tar" origin/release deploy
```

```powershell
scp -i $KEY "$env:TEMP\lobby-deploy.tar" "$HOME\.ssh\lobby_bot_ci_deploy.pub" "ubuntu@${NEW}:/tmp/"
```

```powershell
ssh -i $KEY "ubuntu@$NEW" "rm -rf /tmp/lobby-src && mkdir /tmp/lobby-src && tar -xf /tmp/lobby-deploy.tar -C /tmp/lobby-src && sudo bash /tmp/lobby-src/deploy/bootstrap.sh --ci-key-file /tmp/lobby_bot_ci_deploy.pub"
```

It takes 5–10 minutes and ends with a summary. On Google it should show `network MTU 1500` and
`ufw: inbound SSH only`; on Oracle, `provider firewall rules … kept`.

**Don't deploy to NEW yet.** Its settings come over in step 3 first.

## Step 2: let the NEW server read the repository

```powershell
ssh -i $KEY "ubuntu@$NEW" "sudo install -m 644 /home/deploy/.ssh/github_deploy.pub /tmp/server_key.pub"
```

```powershell
scp -i $KEY "ubuntu@${NEW}:/tmp/server_key.pub" "$env:TEMP\server_key.pub"
```

```powershell
gh repo deploy-key add "$env:TEMP\server_key.pub" --title "lobby-bot server $NEW"
```

It should print "Deploy key added". The key is read-only.

## Step 3: copy the settings from OLD to NEW

These two lines copy each settings file straight from server to server. `tr -d '\r'` removes the Windows
line endings PowerShell adds on the way.

```powershell
ssh -i $KEY "ubuntu@$OLD" "sudo cat /etc/lobby-bot/app.env" | ssh -i $KEY "ubuntu@$NEW" "tr -d '\r' | sudo tee /etc/lobby-bot/app.env > /dev/null"
```

```powershell
ssh -i $KEY "ubuntu@$OLD" "sudo cat /etc/lobby-bot/ops.env" | ssh -i $KEY "ubuntu@$NEW" "tr -d '\r' | sudo tee /etc/lobby-bot/ops.env > /dev/null"
```

Set the files' owner and permissions, then compare fingerprints:

```powershell
ssh -i $KEY "ubuntu@$NEW" "sudo chown root:deploy /etc/lobby-bot/app.env /etc/lobby-bot/ops.env && sudo chmod 640 /etc/lobby-bot/app.env /etc/lobby-bot/ops.env"
```

```powershell
ssh -i $KEY "ubuntu@$OLD" "sudo sha256sum /etc/lobby-bot/app.env /etc/lobby-bot/ops.env"
```

```powershell
ssh -i $KEY "ubuntu@$NEW" "sudo sha256sum /etc/lobby-bot/app.env /etc/lobby-bot/ops.env"
```

**The two pairs of long numbers must be identical.**

- If they differ, run the two copy lines again.
- If they still differ, a value contains a non-English character. Set the values by hand with `set-secret`, as in the Google guide's sections 5.4–5.5 or the Oracle guide's sections 6.4–6.5.

The database password in `app.env` now matches OLD's, which is why NEW must not have been deployed before this step.

## Step 4: point GitHub at the NEW server (no downtime yet)

Nothing deploys until step 6, so this is safe while OLD still serves.

```powershell
gh secret set DEPLOY_HOST --body "$NEW"
```

```powershell
$kh = ssh-keyscan -t ed25519 $NEW 2>$null
```

```powershell
$kh
```

```powershell
gh secret set DEPLOY_KNOWN_HOSTS --body "$kh"
```

`$kh` must print one line starting with the IP and `ssh-ed25519`. If it prints nothing, wait a minute and run the `ssh-keyscan` line again.

**From here on, avoid merging into `release`** until step 7 is done: a release would go to NEW before its data is there.

## Step 5: stop the bot on OLD and take the final backup (downtime starts)

```powershell
ssh -i $KEY "ubuntu@$OLD" "sudo systemctl disable --now lobby-backup.timer lobby-healthping.timer lobby-syscheck.timer && sudo docker stop lobby-app-1"
```

This stops the bot and turns off OLD's timers, so OLD sends no false alerts and uploads no more
backups. Postgres stays up for the backup.

```powershell
ssh -i $KEY "ubuntu@$OLD" "sudo /opt/lobby-bot/current/deploy/db-counts.sh" | Tee-Object -FilePath "$env:TEMP\counts-old.txt"
```

```powershell
ssh -i $KEY "ubuntu@$OLD" "sudo -u deploy /opt/lobby-bot/current/deploy/backup.sh switch"
```

- The counts command prints every table with its number of rows, for example `game 95`.
- The backup must end with `Uploaded to b2:…/switch/`.
- If it says the off-site upload failed, check B2 (keys, bucket) and run the backup line again. Don't continue without it.

## Step 6: deploy to the NEW server

```powershell
$sha = git rev-parse origin/release
```

```powershell
gh workflow run release.yml --ref release -f commit=$sha
```

```powershell
Start-Sleep 5; $run = gh run list --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId'; gh run watch $run --exit-status
```

The run tests the commit, then deploys it to NEW. That's the first build there:
- about 5–10 minutes on Oracle;
- about 10–20 minutes on a Google e2-micro.

It must end with ✓ on "Deploy to production".

When it finishes, the bot is online from NEW **with an empty database**. Restore right away (step 7).
Members who use it in these minutes see no lobbies, and anything they create is replaced by the restore.

If the run fails, the old bot can come back in a minute: see "If something goes wrong" below.

## Step 7: restore the data on NEW

Fetch the final backup from B2:

```powershell
$file = ssh -i $KEY "ubuntu@$NEW" "sudo -u deploy /opt/lobby-bot/current/deploy/fetch-backup.sh switch" | Select-Object -Last 1
```

```powershell
$file
```

`$file` must print a path like `/var/backups/lobby-bot/lobby-switch-20261201T101500Z.dump.age`.

Restore it, which replaces NEW's empty database:

```powershell
ssh -t -i $KEY "ubuntu@$NEW" "sudo -u deploy /opt/lobby-bot/current/deploy/restore.sh replace $file -"
```

When it asks for the key, paste the backup key (`AGE-SECRET-KEY-1…`) from your password manager. The input is hidden;
right-click pastes. It must end with **`RESTORED`**. The bot restarts with the data.

## Step 8: check NEW (downtime ends)

```powershell
ssh -i $KEY "ubuntu@$NEW" "sudo /opt/lobby-bot/current/deploy/db-counts.sh" | Tee-Object -FilePath "$env:TEMP\counts-new.txt"
```

```powershell
Compare-Object (Get-Content "$env:TEMP\counts-old.txt") (Get-Content "$env:TEMP\counts-new.txt")
```

```powershell
ssh -i $KEY "ubuntu@$NEW" "sudo -u deploy /opt/lobby-bot/bin/ssh-deploy-command status"
```

- **`Compare-Object` prints nothing** when every table has the same number of rows.
- A difference of a row or two in activity tables is fine if members already used the bot in the last minute.
- `status` shows `current:` with the release commit and `health: healthy`.

Then in Discord:

1. Run `/ping`, then `/admin check` in the client's server.
2. Open an existing lobby or settings panel: the data from before the move is there.
3. Start a test lobby and cancel it.

In Healthchecks.io, the three checks turn green again within about 10 minutes. The nightly backup's
check turns green after the next night.

## Step 9: tidy GitHub

Remove OLD's deploy key:

```powershell
gh repo deploy-key list
```

```powershell
gh repo deploy-key delete <ID of the old server's key>
```

The list shows each key's ID and title. OLD's key is the older one, titled "lobby-bot server (oracle)", "(google)", or with OLD's IP.

## Step 10: keep OLD for a day or two, then delete it

Leave OLD stopped (not deleted) for a day or two, in case you need to go back.

**OLD is Google:** a stopped VM's fixed IP is still billed, about 12 cents a day. Delete it from **Cloud Shell**
(the `>_` icon in the Google console):

```bash
gcloud compute instances delete lobby-bot --zone=us-east1-b --quiet
gcloud compute addresses delete lobby-bot-ip --region=us-east1 --quiet
gcloud compute firewall-rules delete lobby-net-allow-ssh --quiet
gcloud compute networks delete lobby-net --quiet
```

Use the zone and region you created it in. To stop all charges for good, also shut down the project:
**☰**, **IAM & Admin**, **Settings**, **Shut down**.

**OLD is Oracle:**

1. Oracle console, **☰**, **Compute**, **Instances**, compartment **lobby-bot**.
2. Click **lobby-bot**, then **Actions** (or **⋮**), then **Terminate**.
3. Tick **Permanently delete the attached boot volume**, then click **Terminate instance**.

The network can stay; it costs nothing.

## If something goes wrong: go back to OLD

Use this any time before step 10, for example if the deploy in step 6 or the restore in step 7 fails.
Anything members did on NEW after the restore is lost.

```powershell
gh secret set DEPLOY_HOST --body "$OLD"
```

```powershell
$kh = ssh-keyscan -t ed25519 $OLD 2>$null; gh secret set DEPLOY_KNOWN_HOSTS --body "$kh"
```

```powershell
ssh -i $KEY "ubuntu@$NEW" "sudo docker stop lobby-app-1; sudo systemctl disable --now lobby-backup.timer lobby-healthping.timer lobby-syscheck.timer"
```

```powershell
ssh -i $KEY "ubuntu@$OLD" "sudo docker start lobby-app-1 && sudo systemctl enable --now lobby-backup.timer lobby-healthping.timer lobby-syscheck.timer"
```

```powershell
ssh -i $KEY "ubuntu@$OLD" "sudo -u deploy /opt/lobby-bot/bin/ssh-deploy-command status"
```

The last command must show `health: healthy`. The bot is back on OLD with the data it had at step 5.

## How this was tested

The [server test](../../deploy/test/server-test.sh) runs this move on a throwaway Ubuntu server:
1. stop the bot;
2. count rows (`db-counts.sh`);
3. back up with `backup.sh switch`;
4. delete the local copy;
5. fetch the newest off-site copy with `fetch-backup.sh switch`;
6. restore it with `restore.sh replace`;
7. compare every table's row count.

What isn't covered there needs the real servers:
- copying the settings between two servers;
- the GitHub secrets;
- the provider steps.

Those are the PowerShell lines above.
