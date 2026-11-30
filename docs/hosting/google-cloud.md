# Hosting option B: Google Cloud (your account)

The bot runs on Google Cloud's free **e2-micro** server in a US region. You own the account. The server,
its disk and its traffic are inside Google's free limits; **only the public IPv4 address is paid**.

| | |
|---|---|
| Monthly cost | **About $3.65** for the IPv4 address ($0.005 an hour; Google's free tier covers 1 hour a month), plus any tax Google adds in your country. The first 90 days are paid from the $300 sign-up credit. |
| Server | e2-micro (x86, 2 shared vCPUs), 1 GB memory, 2 GB swap, 30 GB standard disk, Ubuntu 24.04 |
| Region | `us-east1` (South Carolina), close to Discord and to the US players |
| Code changes needed | None more. This branch already sizes the containers for a 1 GB server. |
| Time | About 1.5 hours |

The other option is [Oracle in the client's account](oracle-client-account.md), which is $0. Both use the
same scripts, so you can switch later (section 9).

## Why the IP address costs money, and why the rest stays free

**The IPv4 address can't be avoided.**

- Google charges for every public IPv4 address in use on a VM.
- An IPv6-only server would be free, but Discord, GitHub and Backblaze have no IPv6 addresses (checked with DNS). The bot can't run without IPv4.

**The free parts, and how this setup stays inside them:**

| Free allowance (per month) | This setup |
|---|---|
| 1 e2-micro VM, only in `us-west1`, `us-central1` or `us-east1` | 1 e2-micro in `us-east1` |
| 30 GB of **standard** persistent disk | 30 GB, type `pd-standard`. The console's default "balanced" disk is **not** free, which is why we use commands. |
| Outbound traffic: 200 GB on the **Standard** network tier | The server uses Standard tier. The bot sends well under 2 GB a month. |

A $5 monthly budget alert (section 2) emails you if anything else ever starts costing money.

**What we measured:**

- **Running:** the bot uses about 130 MB, Postgres about 50 MB and Redis about 10 MB.
- **Image build during a deploy:** it peaks at about 770 MB. That was measured in a 1 GB, 1-CPU container, with no memory errors. On the server the 2 GB swap absorbs this peak, so deploys are slower but safe.

---

## 1. Create the Google Cloud account

1. Open `https://console.cloud.google.com/freetrial` and sign in with your Google account, or create one.
2. **Country:** Egypt (where you and your card are).
3. Accept the terms and click **Continue**.
4. **Account type:** **Individual**.
5. Fill in your name and address exactly as your bank has them.
6. **Payment method:** add your Visa.
   - Google may place a small temporary hold to check the card.
   - During the 90-day free trial Google does **not** charge the card. It only uses the $300 credit.
7. Click **Start my free trial**.
8. Google may ask for extra identity checks, such as a photo of the card or an ID. Complete them if asked.

When it finishes you're in the console with a $300 credit for 90 days.

## 2. Create the project and the budget alert (Cloud Shell)

Everything from here to the end of section 3 is pasted into **Cloud Shell**, a free terminal in the browser
with Google's `gcloud` tool already signed in.

1. In the console's top bar, click the **Activate Cloud Shell** icon (`>_`). The terminal opens at the bottom; wait for the prompt.
2. Paste this block, then press **Enter**. If a window asks to **Authorize** Cloud Shell, click **Authorize**.

```bash
PROJECT="lobby-bot-$(date +%y%m%d%H%M)"
BILLING="$(gcloud billing accounts list --filter=open=true --format='value(name)' --limit=1)"
echo "Billing account: $BILLING   Project: $PROJECT"
gcloud projects create "$PROJECT" --name="Lobby Bot"
gcloud billing projects link "$PROJECT" --billing-account="$BILLING"
gcloud config set project "$PROJECT"
gcloud services enable compute.googleapis.com billingbudgets.googleapis.com
gcloud billing budgets create --billing-account="$BILLING" --display-name="Lobby bot monthly" \
  --budget-amount=5USD --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 \
  --threshold-rule=percent=1.0
```

**What you should see:**

- a billing account ID that isn't empty;
- "Create in progress for [...projects/lobby-bot-...]", then "finished successfully";
- the project linked to billing;
- the two services enabled (this can take a minute);
- the budget created.

**If something fails:**

- **"Billing account" is empty:** the trial didn't finish. Open **☰**, **Billing**, finish the sign-up, then paste the block again.
- **The budget command fails:** create the budget in the console instead. Go to **☰**, **Billing**, **Budgets & alerts**, **Create budget**. Name it `Lobby bot monthly`, keep all projects and services selected, and click **Next**. Set the **Target amount** to `5`, click **Next**, keep the 50%, 90% and 100% thresholds and the email to billing admins, then click **Finish**.

The budget emails you once a month's cost passes $2.50, $4.50 and $5.

- After the trial, the expected bill is about $3.65, so the $2.50 email will come every month. That one is normal.
- The $4.50 and $5 emails mean something else is being charged, so look at **Billing**, **Reports**.
- During the trial, credits cover everything, so these emails stay quiet.

## 3. Create the server (Cloud Shell)

Paste this second block into the same Cloud Shell:

```bash
REGION=us-east1
ZONE=us-east1-b
gcloud compute networks create lobby-net --subnet-mode=auto --mtu=1500
gcloud compute firewall-rules create lobby-net-allow-ssh --network=lobby-net \
  --direction=INGRESS --allow=tcp:22 --source-ranges=0.0.0.0/0
gcloud compute addresses create lobby-bot-ip --region="$REGION" --network-tier=STANDARD
gcloud compute instances create lobby-bot --zone="$ZONE" --machine-type=e2-micro \
  --network=lobby-net --network-tier=STANDARD --address=lobby-bot-ip \
  --image-family=ubuntu-2404-lts-amd64 --image-project=ubuntu-os-cloud \
  --boot-disk-size=30GB --boot-disk-type=pd-standard \
  --metadata=ssh-keys="ubuntu:ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG4KTpCL019WsCqrSfvxMIrL+Vyg5AXZCRYBxlyBf9lW ubuntu"
gcloud compute instances describe lobby-bot --zone="$ZONE" \
  --format='value(networkInterfaces[0].accessConfigs[0].natIP)'
```

The last line prints the server's **IP address**. Copy it.

**What each part does:**

- **`lobby-net`:** a network with MTU 1500. Google's default network uses 1460, which can stall some secure connections from inside Docker. The bootstrap warns if the MTU is wrong.
- **The firewall rule:** opens only SSH (port 22). GitHub's deploy runners use changing addresses, so the rule allows any source; keys are the protection, and passwords are turned off.
- **`lobby-bot-ip`:** a fixed Standard-tier IPv4 address, so the IP never changes, even after a stop and start.
- **The VM:** an e2-micro, Ubuntu 24.04 x86, with a 30 GB standard disk.
- **The key** (`ssh-keys`) is the public half of `~/.ssh/lobby_bot_admin`, with `ubuntu` at the end. Google names the login user after that last word, so the login is `ubuntu`.

**If it fails:**

- **"ZONE_RESOURCE_POOL_EXHAUSTED" or "does not have enough resources":**
  - Change `ZONE=` to `us-east1-c`, then `us-east1-d`.
  - Delete the half-made VM first if one exists: `gcloud compute instances delete lobby-bot --zone=us-east1-b --quiet`.
  - Then paste only the `gcloud compute instances create …` command and the line after it again.
  - The network, firewall rule and address already exist, so their "already exists" errors are fine.
- **To use another free region:** delete the address (`gcloud compute addresses delete lobby-bot-ip --region=us-east1 --quiet`), then set `REGION=us-central1` and `ZONE=us-central1-a` and paste the block again. The other free region is `us-west1` (zone `us-west1-b`).
- **Never** pick another region or machine type: only e2-micro in those three regions is free.

Check you can log in. In PowerShell on your PC:

```powershell
ssh -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP>
```

Type `yes` to the fingerprint question. If it says "Permission denied", wait one minute (Google's agent is
still adding the key) and try again. Then `exit`.

**Check the server is the free kind:**

1. **☰**, **Compute Engine**, **VM instances**, then click **lobby-bot**.
2. **Machine type** should be `e2-micro` and the **zone** `us-east1-…`.
3. Under **Storage**, the boot disk **Type** should be **Standard persistent disk**, 30 GB.
4. Under **Network interfaces**, the **Network tier** should be **Standard**.

## 4. Your other accounts (all free)

These are the same for both hosting options. Skip any you already made.

### 4.1 The production Discord bot

1. `https://discord.com/developers/applications`, then **New Application**.
2. Name it as members should see it (for example "Game Lobby"), tick the terms, and click **Create**.
3. **General Information:** copy the **Application ID**. It isn't secret.
4. **Bot**, left menu:
   - turn on **Server Members Intent** and **Presence Intent**, then **Save Changes**;
   - leave **Public Bot** on, so the client's admins can invite it.
5. Don't copy the token yet; you'll paste it straight onto the server in step 5.5.

### 4.2 Backblaze B2: off-site backups

1. Sign up at `https://www.backblaze.com/sign-up/cloud-storage` (no card needed). Region: **US East**.
2. **Buckets**, **Create a Bucket**, and fill in:
   - **Name:** `lobby-bot-backups-` followed by 6 digits;
   - **Files in Bucket:** **Private**;
   - **Default Encryption:** Disable;
   - **Object Lock:** Disable.

   Then click **Create**.
3. **Application Keys**, **Add a New Application Key**, and fill in:
   - **Name:** `lobby-bot-server`;
   - **Allow access to Bucket(s):** that bucket;
   - **Type of Access:** **Read and Write**.

   Then click **Create New Key**.
4. Keep that page open. **keyID** and **applicationKey** are shown only once; you'll paste them on the server in step 5.5.

Backups are tiny (a few MB a night), so they stay far inside Google's free outbound traffic.

### 4.3 Healthchecks.io: alert emails

1. Sign up at `https://healthchecks.io`.
2. Click **Add Check** three times. For each check, set the name, then under **Change Schedule** the period and grace time:

   | Name | Period | Grace time |
   |---|---|---|
   | `lobby-bot health` | 5 minutes | 10 minutes |
   | `lobby-bot backup` | 1 day | 2 hours |
   | `lobby-bot system` | 1 day | 2 hours |

3. Copy each check's ping URL (`https://hc-ping.com/...`).

### 4.4 The backup key

`C:\Users\LENOVO\lobby-bot-backup-key.txt` holds the key that decrypts backups.

1. Copy its three lines into your password manager as "Lobby bot backup key".
2. Delete the file and empty the Recycle Bin.

The public half, which goes on the server, is
`age1fepgkavq8060jcw2almul5ke6v28fut2te05a2g99hn4vu7y9ufsl9m88s`.

## 5. Set up the server

Run these in PowerShell on your PC from the repository folder, branch `main` once the cloud release is
merged (`milestone/m7-cloud-release` until then). Replace `<IP>` everywhere. Claude can run steps 5.1–5.4
for you; step 5.5 is yours because it involves secrets.

### 5.1 Copy the setup files and run the bootstrap

```powershell
cd "F:\Discord Game Lobby Bot"
```

```powershell
scp -i $HOME\.ssh\lobby_bot_admin -r deploy ubuntu@<IP>:/tmp/lobby-deploy
```

```powershell
scp -i $HOME\.ssh\lobby_bot_admin $HOME\.ssh\lobby_bot_ci_deploy.pub ubuntu@<IP>:/tmp/lobby-deploy/ci.pub
```

```powershell
ssh -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP> "sudo bash /tmp/lobby-deploy/bootstrap.sh --ci-key-file /tmp/lobby-deploy/ci.pub"
```

It takes about 5–10 minutes on the small server, then prints a summary.

- On Google it should show `ufw: inbound SSH only`, `network MTU 1500`, `2 GB swap`, and the Google guest agent as active.
- Run the last command again: it should end with "nothing changed".

### 5.2 Let the server read the repository

```powershell
ssh -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP> "sudo install -m 644 /home/deploy/.ssh/github_deploy.pub /tmp/server_key.pub"
```

```powershell
scp -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP>:/tmp/server_key.pub "$env:TEMP\server_key.pub"
```

```powershell
gh repo deploy-key add "$env:TEMP\server_key.pub" --title "lobby-bot server (google)"
```

The key is copied as a file rather than with `>`, because PowerShell's `>` can change a file's encoding and GitHub would reject the key.

The key is read-only, which is the default.

### 5.3 Point GitHub at the server

```powershell
gh secret set DEPLOY_HOST --body "<IP>"
```

```powershell
$kh = ssh-keyscan -t ed25519 <IP> 2>$null; $kh
```

```powershell
gh secret set DEPLOY_KNOWN_HOSTS --body "$kh"
```

The first command must print one line starting with the IP and `ssh-ed25519`.

`DEPLOY_SSH_KEY` is already set. After this step, delete the CI private key from your PC: it only lives in GitHub now.

```powershell
Remove-Item $HOME\.ssh\lobby_bot_ci_deploy
```

### 5.4 Settings that aren't secret

Log in with `ssh -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP>`, then run each line, filling in your values:

```bash
echo 'age1fepgkavq8060jcw2almul5ke6v28fut2te05a2g99hn4vu7y9ufsl9m88s' | sudo /opt/lobby-bot/bin/set-secret ops AGE_RECIPIENT
echo '<bucket name>' | sudo /opt/lobby-bot/bin/set-secret ops B2_BUCKET
echo '<health ping URL>' | sudo /opt/lobby-bot/bin/set-secret ops HC_PING_HEALTH
echo '<backup ping URL>' | sudo /opt/lobby-bot/bin/set-secret ops HC_PING_BACKUP
echo '<system ping URL>' | sudo /opt/lobby-bot/bin/set-secret ops HC_PING_SYSTEM
echo '<Application ID>' | sudo /opt/lobby-bot/bin/set-secret app DISCORD_APP_ID
```

### 5.5 The three secrets (only you)

Still logged in, run each command. Each one asks for the value with hidden input; right-click pastes.

```bash
sudo /opt/lobby-bot/bin/set-secret app DISCORD_TOKEN
```

To get the token: Developer Portal, your production app, **Bot**, **Reset Token**, **Yes, do it!**, **Copy**.

```bash
sudo /opt/lobby-bot/bin/set-secret ops B2_KEY_ID
```

```bash
sudo /opt/lobby-bot/bin/set-secret ops B2_APPLICATION_KEY
```

Each replies "… set in … (N characters)". Type `exit`.

## 6. Go live: the first release

1. Merge the cloud-release pull request into `main` on GitHub (CI must be green).
2. Create the `release` branch from `main`. This starts the first deploy:

   ```powershell
   git fetch origin
   ```

   ```powershell
   git push origin origin/main:refs/heads/release
   ```

3. On GitHub, open **Actions**, then **Release**, and watch it.
   - "Checks" runs first, then "Deploy to production".
   - The first deploy takes about 10–20 minutes on the e2-micro, because the server builds the image. Later deploys reuse cached layers and are faster.
   - The job allows 45 minutes.
4. Green means the bot is live. Invite it to a server with this link, putting the production Application ID in place of `<APP_ID>`:

   ```text
   https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot+applications.commands&permissions=369636756497
   ```

   Then run `/ping` and `/admin check` in that server.

From now on, every release is a pull request from `main` into `release` ([runbook](../runbook.md#releasing)).

## 7. Live checks

Do these with Claude, who gives click-by-click steps. Record the results in
[M7-results.md](../milestones/M7-results.md).

| # | Check |
|---|---|
| L1 | Bootstrap result; only port 22 reachable |
| L2 | Merge into `release` deploys automatically |
| L3 | A failing check stops a release before the server |
| L4 | **Run workflow** (redeploy) works |
| L5 | A backup reaches B2; restore drill on the server passes |
| L6 | Stopping the bot sends a Healthchecks email; starting it clears it |
| L7 | A lobby works end to end; restarting during a lobby keeps it |
| L8 | The bot keeps running with your PC off |
| L9 | After a week: `free -m` shows memory OK and little swap in use. **Billing**, **Reports** for the project shows only the IP address with a cost (the VM, disk and traffic at $0 after the free-tier credit). |

## 8. Before day 90: keep the server running after the trial

The trial ends after 90 days, or earlier if the $300 is used up (it won't be: the setup uses about $4 a
month). When it ends, Google **stops the server** unless the account is upgraded. Upgrading is what lets
Google charge the card the ~$3.65 a month.

Around **day 80**:

1. Open the console. Click **Activate** in the banner at the top, or go to **☰**, **Billing**, **Overview**, **Upgrade**.
2. Confirm. Unused credit stays until it expires, and the free tier continues.
3. Check the budget from section 2 still exists (**☰**, **Billing**, **Budgets & alerts**).

**What to expect after that:**

- A monthly invoice of about $3.65 plus local tax.
- If an invoice is ever higher, open **Billing**, **Reports**, group by **SKU**, and see what's charged. The usual culprit would be a second VM or disk created by mistake; delete it.

Put a reminder in your calendar for day 80 now.

## 9. Switching between options later

The server setup is the same everywhere, so moving between Google and Oracle (in either direction) is
written out command by command in **[switching.md](switching.md)**. In short:

1. Create the new server (this guide's section 3, or the Oracle guide's section 4).
2. Bootstrap it, add its deploy key, copy `app.env` and `ops.env` from the old server.
3. Update `DEPLOY_HOST` and `DEPLOY_KNOWN_HOSTS`.
4. Stop the old bot.
5. **Run workflow** to deploy the current commit.
6. Restore the newest backup with `restore.sh replace`.
7. Check, then delete the old server.

When leaving Google, delete everything in Cloud Shell, or shut the whole project down (**☰**, **IAM & Admin**, **Settings**, **Shut down**). The IP address keeps costing money until it is deleted:

```bash
gcloud compute instances delete lobby-bot --zone=us-east1-b --quiet
gcloud compute addresses delete lobby-bot-ip --region=us-east1 --quiet
```

## Google Cloud rules to remember

- **One** e2-micro, in `us-west1`, `us-central1` or `us-east1`, with a **standard** persistent disk of at most 30 GB. Any other VM, disk type or region is billed.
- Keep the **Standard** network tier: 200 GB of free outbound traffic a month. The Premium tier's free allowance is only 1 GB.
- Don't create snapshots, load balancers, or Cloud NAT; they aren't needed and are billed.
- A server that is **stopped** still keeps its fixed IP address, which is billed at $0.01 an hour while unused. Delete the address if the server is gone for good.
- Google has no idle rule: a quiet server is never reclaimed.
