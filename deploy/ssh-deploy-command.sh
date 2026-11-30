#!/usr/bin/env bash
# The only program the CI deploy key may run (authorized_keys: restrict,command="...").
# Installed to /opt/lobby-bot/bin/ssh-deploy-command by bootstrap.sh. Accepted requests:
#   deploy <40-character commit>   deploy a commit that is on the release branch
#   status                         print the running commit and its health
# Run by hand as the deploy user with the same words as arguments.
set -Eeuo pipefail

ROOT="${LOBBY_ROOT:-/opt/lobby-bot}"
CONFIG="${LOBBY_CONFIG_DIR:-/etc/lobby-bot}"
REPO="$ROOT/repo.git"

request="${SSH_ORIGINAL_COMMAND:-$*}"
read -r verb sha extra <<<"$request" || true

set -a
# shellcheck source=/dev/null
. "$CONFIG/ops.env"
set +a
RELEASE_BRANCH="${RELEASE_BRANCH:-release}"

app_health() {
  local id
  id="$(docker ps -q --filter label=com.docker.compose.project=lobby --filter label=com.docker.compose.service=app | head -n 1)"
  [[ -n "$id" ]] || {
    echo "not running"
    return
  }
  docker inspect -f '{{.State.Health.Status}}' "$id"
}

case "$verb" in
  status)
    echo "current:  $(cat "$ROOT/state/current" 2>/dev/null || echo none)"
    echo "previous: $(cat "$ROOT/state/previous" 2>/dev/null || echo none)"
    echo "health:   $(app_health)"
    ;;

  deploy)
    [[ -z "${extra:-}" && "${sha:-}" =~ ^[0-9a-f]{40}$ ]] || {
      echo "Refused: expected 'deploy <40-character commit>'." >&2
      exit 2
    }
    mkdir -p "$ROOT/logs"
    log="$ROOT/logs/deploy-$(date -u +%Y%m%dT%H%M%SZ)-${sha:0:12}.log"
    exec > >(tee -a "$log") 2>&1
    echo "==> Request: deploy $sha"

    if [[ ! -d "$REPO" ]]; then
      git clone --quiet --bare "$REPO_URL" "$REPO"
      git -C "$REPO" config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'
    fi
    git -C "$REPO" fetch --quiet --prune origin
    if ! git -C "$REPO" merge-base --is-ancestor "$sha" "refs/remotes/origin/$RELEASE_BRANCH" 2>/dev/null; then
      echo "Refused: $sha is not on the $RELEASE_BRANCH branch." >&2
      exit 3
    fi

    release="$ROOT/releases/$sha"
    if [[ ! -f "$release/.complete" ]]; then
      rm -rf "$release"
      mkdir -p "$release"
      git -C "$REPO" archive "$sha" | tar -x -C "$release"
      touch "$release/.complete"
    fi

    # One deploy at a time. A second request waits up to 15 minutes for the first.
    exec 9>"$ROOT/state/deploy.lock"
    flock -w 900 9 || {
      echo "Refused: another deploy is still running." >&2
      exit 4
    }
    "$release/deploy/deploy.sh" "$sha"
    ;;

  *)
    echo "Refused: only 'deploy <commit>' and 'status' are allowed." >&2
    exit 2
    ;;
esac
