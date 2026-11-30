# Hosting option A: Oracle Cloud, in the client's account

The bot runs on an Oracle Cloud **Always Free** server that belongs to the client. The client creates
the Oracle account and gives you (the developer) an admin login limited to the bot's part of the account.
You then create and run the server.

| | |
|---|---|
| Monthly cost | **$0**, as long as the account is never upgraded |
| Server | Ampere A1 (ARM), 2 cores, 2 GB memory, 2 GB swap, 50 GB disk, Ubuntu 24.04 |
| Region | US East (Ashburn), close to Discord and to the US players |
| Who owns what | The client owns the Oracle account and pays nothing. You get an admin user for one compartment. |
| Code changes needed | None. The repository already targets this setup. |
| Time | Client: about 40 minutes, plus Oracle's approval (minutes to a day). You: about 1.5 hours. |

The other option is [Google Cloud](google-cloud.md). It costs about $3.65 a month, but you own it and no
client sign-up is involved. Both use the same scripts, so you can switch later (section 9).

---

## 0. Before you start: send this to the client

Send the client sections 1 and 2 of this guide, or the message below. Agree on one point first: **the
client never presses "Upgrade" in the Oracle console.** That is what keeps the account free.

> To host the bot for free we'll use Oracle Cloud's Always Free plan in your name. It takes about 40
> minutes. You need an email address, a phone and a credit or debit card. The card is only checked:
> Oracle places a temporary hold that your bank releases in a few days, and nothing is charged as long
> as the account is never upgraded. After the sign-up you'll create a login for me that can only manage
> the bot's server. I'll send you the exact steps.

---

## 1. Client: create the Oracle account

1. Open `https://signup.cloud.oracle.com`.
2. **Country/Territory:** the country where the client lives and where their card was issued. These must match.
3. **Name and Email:** the client's real name, as on the card. Click **Verify my email**, then the link in the email.
4. **Password:** set it.
5. **Cloud Account Name:** a short name such as `clientnamebots`. Write it down; everyone signs in with it.
6. **Home Region:** **US East (Ashburn)**. It cannot be changed later. Oracle's free servers only exist in the home region.
7. **Address:** the card's billing address, written exactly as the bank has it, in English.
8. **Phone:** verify it with the SMS code.
9. **Payment verification:** add a Visa or Mastercard credit or debit card that works for online payments. Virtual, prepaid and single-use cards are refused.
10. Tick the agreement and click **Start my free trial**.
11. Wait for the email "Your Oracle Cloud account is fully provisioned". It can take from a few minutes to a day.

**If sign-up shows "an error occurred while creating your account":**

- Turn off any VPN.
- Make sure the country, address and card all match.
- Click **Contact Oracle customer service** on that page and ask them to review the sign-up.
- Don't retry many times: repeated failures make it worse.

**Never press "Upgrade" or "Upgrade to paid account"**, now or later.

- The 30-day trial ($300 credit) ends by itself.
- The account then stays on Always Free automatically.
- The bot's server is Always Free, so it keeps running.

## 2. Client: give the developer an admin login

The client does this once, signed in at `https://cloud.oracle.com` with their Cloud Account Name. Menu
names can differ slightly between console versions; use the console's search bar if a menu moved.

### 2.1 Create a compartment

A compartment is a folder for cloud resources. The developer gets full control of this folder only.

1. **☰** (top left), **Identity & Security**, **Compartments**, **Create compartment**.
2. **Name:** `lobby-bot`.
3. **Description:** `Discord lobby bot server`.
4. **Parent compartment:** the root (the Cloud Account Name).
5. Click **Create compartment**.

### 2.2 Create a group

1. **☰**, **Identity & Security**, **Domains**, then click **Default**.
2. Open **User management**, scroll to **Groups**, and click **Create group**.
3. **Name:** `LobbyBotAdmins`.
4. **Description:** `Manages the lobby bot compartment`.
5. Click **Create**.

### 2.3 Create the developer's user

1. Still in the **Default** domain, go to **User management**, **Users**, **Create**.
2. **First name / Last name:** the developer's name.
3. **Username / Email:** the developer's email.
4. **Groups:** tick **LobbyBotAdmins**.
5. Click **Create**. Oracle emails the developer an activation link.

### 2.4 Give the group its permissions

1. **☰**, **Identity & Security**, **Policies**.
2. On the left, set **Compartment** to the **root** (the Cloud Account Name), then click **Create policy**.
3. **Name:** `lobby-bot-admins`.
4. **Description:** `Developer manages the lobby bot compartment`.
5. **Compartment:** the root.
6. Turn on **Show manual editor** and paste these two lines:

   ```text
   Allow group 'Default'/'LobbyBotAdmins' to manage all-resources in compartment lobby-bot
   Allow group 'Default'/'LobbyBotAdmins' to inspect all-resources in tenancy
   ```

7. Click **Create**.

What the two lines mean:

- **Line 1:** the developer can create and manage anything inside `lobby-bot`.
- **Line 2:** the developer can list (not open or change) things in the rest of the account. The console needs that to show availability domains and the free limits.

The developer cannot change billing, users or anything outside the compartment.

### 2.5 Optional but recommended: a $1 budget alert

1. **☰**, **Billing & Cost Management**, **Budgets**, **Create budget**.
2. **Name:** `alert`.
3. **Target:** the root compartment.
4. **Monthly budget amount:** `1`.
5. **Alert rule:** **Actual spend**, threshold **Percentage of budget**, value `1`.
6. **Email:** the client's email.
7. Click **Create**.

Spending should always be $0, so any email from this budget means something needs a look.

### 2.6 Send to the developer

- The **Cloud Account Name**.
- A short note that the user is created. The activation email comes from Oracle.

## 3. You: sign in for the first time

1. Open the activation email from Oracle and click **Activate your account**. Set a password.
2. Set up **multi-factor authentication** when asked, with Oracle Mobile Authenticator or any authenticator app.
3. Sign in at `https://cloud.oracle.com` with these values:
   - **Cloud Account Name:** the client's;
   - **Identity domain:** **Default**;
   - **Username:** your email.
4. Top right: check the region shows **US East (Ashburn)**.

## 4. You: create the server

1. **☰**, **Compute**, **Instances**.
2. On the left, set **Compartment** to **lobby-bot**. If you skip this, creation fails with a permission error.
3. Click **Create instance**.
4. **Name:** `lobby-bot`. **Create in compartment:** `lobby-bot`.
5. **Placement:** AD-1 (change it only if step 11 says out of capacity).
6. **Image:** **Change image**, then **Ubuntu**, then **Canonical Ubuntu 24.04**, the one *without* "Minimal". Click **Select image**.
7. **Shape:** **Change shape**, then **Virtual machine**, then **Ampere**, then tick **VM.Standard.A1.Flex** (it says "Always Free-eligible").
   - **Number of OCPUs:** `2`. **Amount of memory (GB):** `2`. Click **Select shape**.
   - The image name should now end in `aarch64`.
8. **Networking:**
   - Choose **Create new virtual cloud network**, in compartment `lobby-bot`.
   - Choose **Create new public subnet**.
   - Make sure **Automatically assign public IPv4 address** is on.
9. **Add SSH keys:** choose **Paste public keys** and paste exactly:

   ```text
   ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIG4KTpCL019WsCqrSfvxMIrL+Vyg5AXZCRYBxlyBf9lW lobby-bot admin
   ```

   This is the public half of `~/.ssh/lobby_bot_admin` on your PC.
10. **Boot volume:** tick **Specify a custom boot volume size** and enter `50`.
11. Check the summary says **Always Free-eligible**, then click **Create**.
    - **"Out of capacity":** go back to **Placement** and try **AD-2**, then **AD-3**.
    - If all fail, retry in a few hours. Early morning or late night US time usually works.
12. Wait for **Running**. Copy the **Public IP address**.

The new network's default security list allows inbound SSH (port 22) only. Leave it like that.

Check you can log in. In PowerShell:

```powershell
ssh -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP>
```

Type `yes` to the fingerprint question, then `exit`.

## 5. You: the other accounts (all free)

These belong to you and are the same for both hosting options. Skip any you already made.

### 5.1 The production Discord bot

1. `https://discord.com/developers/applications`, then **New Application**.
2. Name it as members should see it (for example "Game Lobby"), tick the terms, and click **Create**.
3. **General Information:** copy the **Application ID**. It isn't secret.
4. **Bot**, left menu:
   - turn on **Server Members Intent** and **Presence Intent**, then **Save Changes**;
   - leave **Public Bot** on, so the client's admins can invite it.
5. Don't copy the token yet; you'll paste it straight onto the server in step 6.5.

### 5.2 Backblaze B2: off-site backups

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
4. Keep that page open. **keyID** and **applicationKey** are shown only once; you'll paste them on the server in step 6.5.

### 5.3 Healthchecks.io: alert emails

1. Sign up at `https://healthchecks.io`.
2. Click **Add Check** three times. For each check, set the name, then under **Change Schedule** the period and grace time:

   | Name | Period | Grace time |
   |---|---|---|
   | `lobby-bot health` | 5 minutes | 10 minutes |
   | `lobby-bot backup` | 1 day | 2 hours |
   | `lobby-bot system` | 1 day | 2 hours |

3. Copy each check's ping URL (`https://hc-ping.com/...`).

### 5.4 The backup key

`C:\Users\LENOVO\lobby-bot-backup-key.txt` holds the key that decrypts backups.

1. Copy its three lines into your password manager as "Lobby bot backup key".
2. Delete the file and empty the Recycle Bin.

The public half, which goes on the server, is
`age1fepgkavq8060jcw2almul5ke6v28fut2te05a2g99hn4vu7y9ufsl9m88s`.

## 6. You: set up the server

Run these in PowerShell on your PC from the repository folder, branch `main` once the cloud release is
merged (`milestone/m7-cloud-release` until then). Replace `<IP>` everywhere. Claude can run steps 6.1–6.4
for you; step 6.5 is yours because it involves secrets.

### 6.1 Copy the setup files and run the bootstrap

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

It takes about 5 minutes, then prints a summary.

- On Oracle it says the provider firewall rules were kept, and shows the Oracle Cloud Agent as active.
- Run the last command again: it should end with "nothing changed".

### 6.2 Let the server read the repository

```powershell
ssh -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP> "sudo install -m 644 /home/deploy/.ssh/github_deploy.pub /tmp/server_key.pub"
```

```powershell
scp -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP>:/tmp/server_key.pub "$env:TEMP\server_key.pub"
```

```powershell
gh repo deploy-key add "$env:TEMP\server_key.pub" --title "lobby-bot server (oracle)"
```

The key is copied as a file rather than with `>`, because PowerShell's `>` can change a file's encoding and GitHub would reject the key.

The key is read-only, which is the default.

### 6.3 Point GitHub at the server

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

### 6.4 Settings that aren't secret

Log in with `ssh -i $HOME\.ssh\lobby_bot_admin ubuntu@<IP>`, then run each line, filling in your values:

```bash
echo 'age1fepgkavq8060jcw2almul5ke6v28fut2te05a2g99hn4vu7y9ufsl9m88s' | sudo /opt/lobby-bot/bin/set-secret ops AGE_RECIPIENT
echo '<bucket name>' | sudo /opt/lobby-bot/bin/set-secret ops B2_BUCKET
echo '<health ping URL>' | sudo /opt/lobby-bot/bin/set-secret ops HC_PING_HEALTH
echo '<backup ping URL>' | sudo /opt/lobby-bot/bin/set-secret ops HC_PING_BACKUP
echo '<system ping URL>' | sudo /opt/lobby-bot/bin/set-secret ops HC_PING_SYSTEM
echo '<Application ID>' | sudo /opt/lobby-bot/bin/set-secret app DISCORD_APP_ID
```

### 6.5 The three secrets (only you)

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

## 7. Go live: the first release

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
   - The first deploy takes about 5–10 minutes, because the server builds the image.
4. Green means the bot is live. Invite it to a server with this link, putting the production Application ID in place of `<APP_ID>`:

   ```text
   https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot+applications.commands&permissions=369636756497
   ```

   Then run `/ping` and `/admin check` in that server.

From now on, every release is a pull request from `main` into `release` ([runbook](../runbook.md#releasing)).

## 8. Live checks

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
| L9 | After a week, Oracle's memory chart for the instance sits at 30–70% (**Compute**, **Instances**, **lobby-bot**, **Metrics**) |

## 9. Switching between options later

The server setup is the same everywhere, so moving between Oracle and Google (in either direction) is
written out command by command in **[switching.md](switching.md)**. In short:

1. Create the new server (this guide's section 4, or the Google guide's section 3).
2. Bootstrap it, add its deploy key, copy `app.env` and `ops.env` from the old server.
3. Update `DEPLOY_HOST` and `DEPLOY_KNOWN_HOSTS`.
4. Stop the old bot.
5. **Run workflow** to deploy the current commit.
6. Restore the newest backup with `restore.sh replace`.
7. Check, then delete the old server.

The bot keeps the same Discord identity; members notice about 10 minutes of downtime.

## 10. If the client relationship ends

- **Client side:**
  - remove the developer from **LobbyBotAdmins**, or delete the user;
  - the server keeps running.
- **Developer side**, before handing over:
  - rotate the Discord token and the CI deploy key ([runbook](../runbook.md#settings-and-secrets));
  - decide with the client who keeps the Discord application, the B2 bucket and Healthchecks.

## Oracle rules to remember

- **Never upgrade the account.** Free resources only exist in the home region (Ashburn).
- **Idle rule:** Oracle may reclaim an Always Free server that uses under 20% of its CPU, network *and* memory for 7 days. At 2 GB the bot's measured memory keeps it above that ([runbook](../runbook.md#oracles-idle-rule)).
- **Within the free limits:** the A1 server uses 2 of the 4 free cores and 2 of the 24 GB; the disk uses 50 of the 200 free GB; traffic is far below the free 10 TB a month.
