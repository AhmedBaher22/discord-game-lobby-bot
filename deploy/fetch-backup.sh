#!/usr/bin/env bash
# Downloads the newest backup from the off-site copy (Backblaze B2) into the local backup folder,
# then prints its path on the last line. Used when moving servers or when the server's own copies
# are gone.
#   sudo -u deploy /opt/lobby-bot/current/deploy/fetch-backup.sh [folder]
# folder: nightly, pre-deploy, switch, manual, ... (default: the newest backup in any folder)
set -Eeuo pipefail
# Run from / so tools like find work when started with sudo -u deploy from another user's home.
cd /

folder="${1:-}"
[[ -z "$folder" || "$folder" =~ ^[a-z-]+$ ]] || {
  echo "folder must be lowercase letters and dashes" >&2
  exit 2
}
CONFIG="${LOBBY_CONFIG_DIR:-/etc/lobby-bot}"
BACKUPS="${LOBBY_BACKUP_DIR:-/var/backups/lobby-bot}"

set -a
# shellcheck source=/dev/null
. "$CONFIG/ops.env"
set +a

# Same destination rules as backup.sh. BACKUP_REMOTE overrides it, e.g. for tests.
remote="${BACKUP_REMOTE:-}"
if [[ -z "$remote" ]]; then
  [[ -n "${B2_BUCKET:-}" && -n "${B2_KEY_ID:-}" && -n "${B2_APPLICATION_KEY:-}" ]] || {
    echo "B2 is not set up in $CONFIG/ops.env (B2_BUCKET, B2_KEY_ID, B2_APPLICATION_KEY)" >&2
    exit 1
  }
  export RCLONE_CONFIG_B2_TYPE=b2
  export RCLONE_CONFIG_B2_ACCOUNT="$B2_KEY_ID"
  export RCLONE_CONFIG_B2_KEY="$B2_APPLICATION_KEY"
  remote="b2:$B2_BUCKET"
fi
src="$remote${folder:+/$folder}"

# File names end in a UTC timestamp (lobby-<label>-YYYYMMDDTHHMMSSZ.dump.age), so sort on it.
newest="$(rclone lsf -R --files-only --include 'lobby-*.dump.age' "$src" |
  sed -nE 's/^(.*-([0-9]{8}T[0-9]{6}Z)\.dump\.age)$/\2 \1/p' | sort | tail -n 1 | cut -d' ' -f2-)"
[[ -n "$newest" ]] || {
  echo "No backups found in $src" >&2
  exit 1
}
mkdir -p "$BACKUPS"
target="$BACKUPS/$(basename "$newest")"
rclone copyto --retries 3 "$src/$newest" "$target"
echo "Downloaded $src/$newest ($(du -h "$target" | cut -f1))" >&2
echo "$target"
