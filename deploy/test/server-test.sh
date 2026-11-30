#!/usr/bin/env bash
# End-to-end test of the production setup, in a throwaway Ubuntu 24.04 "server": a privileged
# systemd container that runs its own Docker Engine, reached over real SSH like a cloud VM.
#
#   bash deploy/test/server-test.sh          (KEEP=1 leaves the server running afterwards)
#
# Needs: Docker, ssh, git, and the TEST bot's DISCORD_TOKEN / DISCORD_APP_ID / DEV_GUILD_ID in .env.
# Stop the local dev bot first: the test server logs in with the same test bot.
# It deploys the committed HEAD, so commit first. At the end it puts the test bot's slash
# commands back to the development set (npm run commands:deploy).
set -Eeuo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash on Windows: don't rewrite container paths

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
NAME=lobby-test-server
VOLUME=lobby-test-docker
VOLUME2=lobby-test-containerd
PORT="${TEST_SSH_PORT:-2222}"
work="$(mktemp -d)"
started=$SECONDS

pass() { printf '\033[32mPASS\033[0m  [%4ss] %s\n' "$((SECONDS - started))" "$*"; }
info() { printf '      %s\n' "$*"; }
die() {
  printf '\033[31mFAIL\033[0m  %s\n' "$*" >&2
  exit 1
}
cleanup() {
  if [[ "${KEEP:-}" != 1 ]]; then
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    docker volume rm "$VOLUME" "$VOLUME2" >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

env_value() { grep -E "^$1=" .env | head -n 1 | cut -d= -f2- | tr -d '\r'; }
token="$(env_value DISCORD_TOKEN)"
app_id="$(env_value DISCORD_APP_ID)"
[[ -n "$token" && -n "$app_id" ]] || die ".env needs the test bot's DISCORD_TOKEN and DISCORD_APP_ID"
git diff --quiet HEAD -- deploy .github src Dockerfile data drizzle package.json ||
  die "commit your changes first: the test deploys the committed HEAD"
sha="$(git rev-parse HEAD)"

ssh_opts=(-p "$PORT" -o StrictHostKeyChecking=no -o "UserKnownHostsFile=$work/known_hosts"
  -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=10)
admin() { ssh -i "$work/admin" "${ssh_opts[@]}" ubuntu@127.0.0.1 "$@"; }
ci() { ssh -i "$work/ci" "${ssh_opts[@]}" deploy@127.0.0.1 "$@"; }
put() { printf '%s\n' "$3" | admin "sudo /opt/lobby-bot/bin/set-secret $1 $2" >/dev/null; }
in_repo() { admin "sudo -u deploy bash -s" <<<"cd /srv/work && $1"; }
status_of() { ci status | awk -v k="$1:" '$1 == k {print $2}'; }
wait_status() { # wait_status <seconds> <commit>: current is <commit> and the bot is healthy
  local until=$((SECONDS + $1))
  while ((SECONDS < until)); do
    [[ "$(status_of current)" == "$2" && "$(status_of health)" == healthy ]] && return 0
    sleep 5
  done
  return 1
}

echo "Testing commit $sha"

# ---------------------------------------------------------------------------------------------
ssh-keygen -q -t ed25519 -N '' -C test-admin -f "$work/admin"
ssh-keygen -q -t ed25519 -N '' -C test-ci -f "$work/ci"
docker build -q -t lobby-test-server -f deploy/test/Dockerfile.server deploy/test >/dev/null
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker volume rm "$VOLUME" "$VOLUME2" >/dev/null 2>&1 || true
# Docker 29 keeps images in /var/lib/containerd; both need a real filesystem, not overlay.
docker run -d --name "$NAME" --hostname lobby-test --privileged --cgroupns=host \
  -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock \
  -v "$VOLUME:/var/lib/docker" -v "$VOLUME2:/var/lib/containerd" -p "127.0.0.1:$PORT:22" lobby-test-server >/dev/null
docker exec -i "$NAME" bash -c 'cat > /home/ubuntu/.ssh/authorized_keys &&
  chown ubuntu:ubuntu /home/ubuntu/.ssh/authorized_keys && chmod 600 /home/ubuntu/.ssh/authorized_keys' \
  <"$work/admin.pub"
for _ in $(seq 1 30); do if admin true 2>/dev/null; then break; fi; sleep 2; done
admin true || die "the test server never accepted SSH"
pass "fresh Ubuntu 24.04 server up, SSH as the admin user"

# ---------------------------------------------------------------------------------------------
tar -C deploy -cf - . | admin 'rm -rf /tmp/lobby-deploy && mkdir -p /tmp/lobby-deploy && tar -xf - -C /tmp/lobby-deploy'
admin 'cat > /tmp/lobby-deploy/ci.pub' <"$work/ci.pub"
admin 'sudo bash /tmp/lobby-deploy/bootstrap.sh --ci-key-file /tmp/lobby-deploy/ci.pub' >"$work/b1.log" 2>&1 ||
  {
    tail -n 40 "$work/b1.log"
    die "bootstrap failed"
  }
pass "bootstrap.sh set the server up"
grep -A 30 '==> Summary' "$work/b1.log" | sed 's/^/      /' | head -n 25
admin 'sudo bash /tmp/lobby-deploy/bootstrap.sh --ci-key-file /tmp/lobby-deploy/ci.pub' >"$work/b2.log" 2>&1 ||
  die "second bootstrap run failed"
grep -q 'nothing changed' "$work/b2.log" || {
  grep -A 10 '==> Summary' "$work/b2.log"
  die "second bootstrap run changed things"
}
pass "bootstrap.sh run again: nothing changed"

# ---------------------------------------------------------------------------------------------
sshd="$(admin 'sudo sshd -T')"
grep -qx 'passwordauthentication no' <<<"$sshd" || die "SSH passwords are still allowed"
grep -qx 'permitrootlogin no' <<<"$sshd" || die "root login is still allowed"
pass "SSH: passwords and root login off"
open="$(admin 'ss -tlnH' | awk '{print $4}' | grep -Ev '^(127\.[0-9.]+|\[::1\]):' | grep -Ev ':22$' || true)"
[[ -z "$open" ]] || die "unexpected listening ports: $open"
pass "only port 22 listens on public addresses"
admin 'sudo ufw status' | grep -q 'Status: active' || die "firewall not active"
pass "firewall active (ufw: inbound SSH only)"
out="$(ci 'bash -c id' 2>&1 || true)"
grep -q 'Refused' <<<"$out" || die "the CI key ran something other than the deploy command: $out"
if timeout 20 ssh -i "$work/ci" "${ssh_opts[@]}" -o ExitOnForwardFailure=yes -N -R 0:127.0.0.1:22 deploy@127.0.0.1 2>/dev/null; then
  die "the CI key could open a port forward"
fi
out="$(ci 'deploy 1234' 2>&1 || true)"
grep -q 'Refused' <<<"$out" || die "a malformed deploy request was accepted"
pass "CI key: no shell, no port forwarding, malformed requests refused"

# ---------------------------------------------------------------------------------------------
# Native Windows git needs a Windows path for the bundle.
git bundle create -q "$(cygpath -m "$work" 2>/dev/null || echo "$work")/repo.bundle" HEAD
admin 'cat > /tmp/repo.bundle' <"$work/repo.bundle"
admin "sudo bash -s" <<EOF
set -e
rm -rf /srv/origin.git /srv/work /srv/offsite
git init -q --bare /srv/origin.git
git -C /srv/origin.git fetch -q /tmp/repo.bundle HEAD:refs/heads/release
mkdir -p /srv/offsite /srv/work
chown -R deploy:deploy /srv/origin.git /srv/offsite /srv/work
age-keygen -o /srv/test-age-key.txt 2>/dev/null
chmod 644 /srv/test-age-key.txt
: > /srv/hc.log
systemctl stop hc-mock 2>/dev/null || true
systemd-run -q --unit hc-mock python3 /tmp/lobby-deploy/test/hc-mock.py
EOF
put ops REPO_URL /srv/origin.git
put ops AGE_RECIPIENT "$(admin 'age-keygen -y /srv/test-age-key.txt')"
put ops BACKUP_REMOTE /srv/offsite
put ops HC_PING_HEALTH http://127.0.0.1:8099/health
put ops HC_PING_BACKUP http://127.0.0.1:8099/backup
put ops HC_PING_SYSTEM http://127.0.0.1:8099/system
put app DISCORD_TOKEN "$token"
put app DISCORD_APP_ID "$app_id"
perms="$(admin 'sudo stat -c "%U:%G %a" /etc/lobby-bot/app.env /etc/lobby-bot/ops.env' | sort -u)"
[[ "$perms" == 'root:deploy 640' ]] || die "config files have permissions $perms"
admin 'sudo grep -q "^DISCORD_TOKEN=.\{20,\}" /etc/lobby-bot/app.env' || die "token not stored"
admin 'sudo grep -Eq "^POSTGRES_PASSWORD=[0-9a-f]{32}$" /etc/lobby-bot/app.env' || die "no random database password"
pass "secrets typed into the server with set-secret (files root:deploy 640, random DB password)"

# ---------------------------------------------------------------------------------------------
ci "deploy $sha" >"$work/d1.log" 2>&1 || {
  tail -n 60 "$work/d1.log"
  die "first deploy failed"
}
grep -q "DEPLOYED $sha" "$work/d1.log" || die "first deploy did not report success"
[[ "$(status_of current)" == "$sha" && "$(status_of health)" == healthy ]] || die "status after deploy: $(ci status)"
pass "first deploy: built, migrated, game list loaded, healthy, commands registered"
grep -E '^==>|Unchanged|Built|Healthy|Saved|Uploaded|Global:' "$work/d1.log" | sed 's/^/      /'
games="$(admin "sudo docker exec lobby-postgres-1 psql -U lobby -d lobby -tAc 'SELECT count(*) FROM game'")"
((games >= 90)) || die "only $games games in the catalog"
info "catalog: $games games"
info "memory:"
admin "sudo docker stats --no-stream --format '{{.Name}} {{.MemUsage}}'" | sed 's/^/        /'
admin 'free -m' | sed 's/^/        /'

ci "deploy $sha" >"$work/d2.log" 2>&1 || die "redeploying the same commit failed"
{ grep -q "Already built" "$work/d2.log" && grep -q "DEPLOYED $sha" "$work/d2.log"; } || die "same-commit deploy didn't reuse the image"
pass "deploying the same commit again is harmless (image reused)"

# ---------------------------------------------------------------------------------------------
admin "sudo -u deploy git clone -q -b release /srv/origin.git /srv/work"
in_repo 'git config user.email test@example.com && git config user.name Test'
in_repo 'git checkout -q -b feature && echo "# test" >> README.md && git commit -qam "Feature commit" && git push -q origin feature'
feature="$(in_repo 'git rev-parse HEAD')"
out="$(ci "deploy $feature" 2>&1 || true)"
grep -q 'is not on the release branch' <<<"$out" || die "a commit outside release was not refused: $out"
pass "a commit that isn't on the release branch is refused"

put ops HEALTH_TIMEOUT 60
in_repo "git checkout -q release && sed -i 's|^CMD .*|CMD [\"node\", \"-e\", \"setInterval(() => {}, 1000)\"]|' Dockerfile && git commit -qam 'Broken on purpose: no health endpoint' && git push -q origin release"
bad="$(in_repo 'git rev-parse HEAD')"
if ci "deploy $bad" >"$work/d3.log" 2>&1; then die "a broken release reported success"; fi
grep -q "rolled back: $sha is running again and healthy" "$work/d3.log" || {
  tail -n 30 "$work/d3.log"
  die "the broken release was not rolled back"
}
[[ "$(status_of current)" == "$sha" && "$(status_of health)" == healthy ]] || die "after rollback: $(ci status)"
pass "a broken release is rolled back automatically; the previous version keeps serving"

in_repo 'git revert --no-edit HEAD >/dev/null && git push -q origin release'
fixed="$(in_repo 'git rev-parse HEAD')"
ci "deploy $fixed" >"$work/d4.log" 2>&1 || {
  tail -n 30 "$work/d4.log"
  die "deploying the revert failed"
}
[[ "$(status_of current)" == "$fixed" && "$(status_of previous)" == "$sha" ]] || die "after revert deploy: $(ci status)"
pass "reverting the bad merge deploys the fixed state"
ci "deploy $sha" >"$work/d5.log" 2>&1 || die "redeploying the earlier release failed"
[[ "$(status_of current)" == "$sha" && "$(status_of previous)" == "$fixed" ]] || die "after manual rollback: $(ci status)"
pass "manual rollback: an earlier release commit redeploys"
put ops HEALTH_TIMEOUT 120

# ---------------------------------------------------------------------------------------------
admin 'sudo systemctl start lobby-healthping.service lobby-syscheck.service lobby-backup.service'
sleep 2
log="$(admin 'cat /srv/hc.log')"
grep -q '^GET /health ' <<<"$log" || die "no health ping: $log"
grep -Eq '^POST /system disk [0-9]+% used' <<<"$log" || die "no system ping: $log"
grep -Eq '^POST /backup backup lobby-nightly-' <<<"$log" || die "no backup ping: $log"
admin 'ls /srv/offsite/nightly/' | grep -q '\.dump\.age$' || die "nightly backup not uploaded"
admin 'ls /srv/offsite/pre-deploy/' | grep -q '\.dump\.age$' || die "pre-deploy backup not uploaded"
timers="$(admin "systemctl list-timers 'lobby-*' --no-legend" | wc -l)"
((timers == 3)) || die "expected 3 timers, found $timers"
pass "timers: health ping, system check and nightly backup run and report; backups uploaded"
admin "sudo bash -c 'head -c 64 \$(ls -1t /var/backups/lobby-bot/*.age | head -n 1)'" | grep -q 'age-encryption.org' ||
  die "backup file is not age-encrypted"
pass "backups are encrypted (age)"

latest="$(admin 'sudo bash -c "ls -1t /var/backups/lobby-bot/lobby-nightly-*.age | head -n 1"')"
admin "sudo -u deploy /opt/lobby-bot/current/deploy/restore.sh drill $latest /srv/test-age-key.txt" >"$work/r1.log" 2>&1 || {
  cat "$work/r1.log"
  die "restore drill failed"
}
grep -q 'DRILL' "$work/r1.log" || die "restore drill gave no verdict"
grep -E 'Restored|DRILL' "$work/r1.log" | sed 's/^/      /'
pass "restore drill: last night's backup restores into a scratch database"

admin "sudo -u deploy /opt/lobby-bot/current/deploy/restore.sh replace $latest /srv/test-age-key.txt" >"$work/r2.log" 2>&1 || {
  cat "$work/r2.log"
  die "restore replace failed"
}
grep -q 'RESTORED' "$work/r2.log" || die "restore replace gave no verdict"
wait_status 120 "$sha" || die "bot not healthy after restore: $(ci status)"
pass "restore: the backup replaced the live database and the bot came back healthy"

# Moving servers (docs/hosting/switching.md): stop the bot, final backup, fetch the newest
# off-site copy, restore it, and compare every table's row count.
admin 'sudo docker stop lobby-app-1 >/dev/null'
admin 'sudo /opt/lobby-bot/current/deploy/db-counts.sh' >"$work/counts-before.txt" || die "db-counts failed"
grep -Eq '^game [0-9]+$' "$work/counts-before.txt" || die "db-counts gave no game count: $(cat "$work/counts-before.txt")"
admin 'sudo -u deploy /opt/lobby-bot/current/deploy/backup.sh switch' >"$work/s1.log" 2>&1 || {
  cat "$work/s1.log"
  die "the switch backup failed"
}
admin 'sudo rm -f /var/backups/lobby-bot/lobby-switch-*'
# On the new server the freshly deployed bot is running when the restore happens.
admin 'sudo docker start lobby-app-1 >/dev/null'
wait_status 120 "$sha" || die "bot did not start again before the restore: $(ci status)"
newest="$(admin 'sudo -u deploy /opt/lobby-bot/current/deploy/fetch-backup.sh' 2>/dev/null | tail -n 1)"
fetched="$(admin 'sudo -u deploy /opt/lobby-bot/current/deploy/fetch-backup.sh switch' 2>"$work/s2.log" | tail -n 1)"
[[ "$fetched" == /var/backups/lobby-bot/lobby-switch-*.dump.age ]] ||
  die "fetch-backup returned '$fetched': $(cat "$work/s2.log")"
[[ "$newest" == "$fetched" ]] || die "fetch-backup without a folder returned '$newest', not the newest '$fetched'"
admin "sudo -u deploy /opt/lobby-bot/current/deploy/restore.sh replace $fetched /srv/test-age-key.txt" >"$work/s3.log" 2>&1 || {
  cat "$work/s3.log"
  die "restoring the fetched backup failed"
}
wait_status 120 "$sha" || die "bot not healthy after restoring the fetched backup: $(ci status)"
admin 'sudo /opt/lobby-bot/current/deploy/db-counts.sh' >"$work/counts-after.txt"
diff "$work/counts-before.txt" "$work/counts-after.txt" >/dev/null ||
  die "row counts differ after the move: $(diff "$work/counts-before.txt" "$work/counts-after.txt")"
info "$(wc -l <"$work/counts-after.txt") tables, $(awk '{s += $2} END {print s}' "$work/counts-after.txt") rows"
pass "moving servers: newest off-site backup fetched and restored; every table's row count matches"

# ---------------------------------------------------------------------------------------------
admin 'sudo docker stop lobby-app-1 >/dev/null && sudo systemctl start lobby-healthping.service' || true
admin 'cat /srv/hc.log' | grep -q '^POST /health/fail bot is ' || die "a stopped bot was not reported"
admin 'sudo docker start lobby-app-1 >/dev/null'
wait_status 120 "$sha" || die "bot did not come back"
pass "monitoring reports a stopped bot as a failure"

docker restart -t 60 "$NAME" >/dev/null
for _ in $(seq 1 60); do if admin true 2>/dev/null; then break; fi; sleep 3; done
wait_status 240 "$sha" || die "bot not healthy after the server rebooted: $(ci status 2>&1)"
pass "server reboot: Docker and the bot came back by themselves"

echo
echo "ALL SERVER TESTS PASSED in $((SECONDS - started))s"

if grep -q '^DEV_GUILD_ID=.\+' .env; then
  npm run -s commands:deploy >/dev/null && info "test bot's slash commands set back to the development set"
fi
