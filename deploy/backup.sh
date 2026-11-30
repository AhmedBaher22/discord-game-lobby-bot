#!/usr/bin/env bash
# Backs up the database: pg_dump (custom format) -> encrypted with age -> local folder -> off-site.
#   backup.sh nightly      run by the lobby-backup timer; pings HC_PING_BACKUP
#   backup.sh pre-deploy   run by deploy.sh before migrations
# Exit codes: 0 ok, 3 saved locally but the off-site upload failed, anything else: no backup.
set -Eeuo pipefail
# Run from / so tools like find work when started with sudo -u deploy from another user's home.
cd /

label="${1:-manual}"
[[ "$label" =~ ^[a-z-]+$ ]] || {
  echo "label must be lowercase letters and dashes" >&2
  exit 2
}
CONFIG="${LOBBY_CONFIG_DIR:-/etc/lobby-bot}"
BACKUPS="${LOBBY_BACKUP_DIR:-/var/backups/lobby-bot}"

set -a
# shellcheck source=/dev/null
. "$CONFIG/ops.env"
set +a
KEEP_LOCAL="${BACKUP_KEEP_LOCAL_DAYS:-7}"
KEEP_REMOTE="${BACKUP_KEEP_REMOTE_DAYS:-30}"

ping() { # ping <url> [fail] [message]
  local url="$1"
  [[ -n "$url" ]] || return 0
  [[ "${2:-}" == fail ]] && url="$url/fail"
  curl -fsS -m 10 --retry 3 --data-raw "${3:-}" "$url" >/dev/null || true
}
# shellcheck disable=SC2329 # called by the ERR trap
on_error() {
  echo "BACKUP FAILED ($label)" >&2
  [[ "$label" == nightly ]] && ping "${HC_PING_BACKUP:-}" fail "backup failed on $(hostname)"
}
trap on_error ERR

[[ -n "${AGE_RECIPIENT:-}" ]] || {
  echo "AGE_RECIPIENT is empty in $CONFIG/ops.env" >&2
  false
}
postgres="$(docker ps -q --filter label=com.docker.compose.project=lobby --filter label=com.docker.compose.service=postgres | head -n 1)"
[[ -n "$postgres" ]] || {
  echo "Postgres is not running" >&2
  false
}

mkdir -p "$BACKUPS"
file="$BACKUPS/lobby-$label-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
docker exec "$postgres" pg_dump -U lobby -d lobby --format=custom --compress=9 |
  age --encrypt --recipient "$AGE_RECIPIENT" --output "$file.part"
mv "$file.part" "$file"
size="$(du -h "$file" | cut -f1)"
echo "Saved $file ($size)"
find "$BACKUPS" -name 'lobby-*.dump.age' -mtime +"$KEEP_LOCAL" -delete

# Off-site copy. BACKUP_REMOTE overrides the destination (any rclone path), e.g. for tests.
remote="${BACKUP_REMOTE:-}"
if [[ -z "$remote" && -n "${B2_BUCKET:-}" ]]; then
  export RCLONE_CONFIG_B2_TYPE=b2
  export RCLONE_CONFIG_B2_ACCOUNT="${B2_KEY_ID:-}"
  export RCLONE_CONFIG_B2_KEY="${B2_APPLICATION_KEY:-}"
  # Delete for real rather than hiding old versions, so retention frees the space.
  export RCLONE_CONFIG_B2_HARD_DELETE=true
  remote="b2:$B2_BUCKET"
fi
status=0
if [[ -z "$remote" ]]; then
  echo "WARN: no off-site destination set (B2_BUCKET is empty); the backup is on this server only."
  status=3
elif rclone copyto --retries 3 "$file" "$remote/$label/$(basename "$file")" &&
  rclone delete --min-age "${KEEP_REMOTE}d" "$remote"; then
  echo "Uploaded to $remote/$label/"
else
  echo "WARN: the off-site upload failed." >&2
  status=3
fi

trap - ERR
if [[ "$label" == nightly ]]; then
  if ((status == 0)); then
    ping "${HC_PING_BACKUP:-}" '' "backup $(basename "$file") $size"
  else
    ping "${HC_PING_BACKUP:-}" fail "backup saved locally, but the off-site copy failed"
  fi
fi
exit "$status"
